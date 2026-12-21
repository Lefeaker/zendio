import { textRangeEncoder, expandTextRanges } from './textRanges';
import { z } from 'zod';
import { measureSessionDraftValueBytes } from '@shared/sessionDrafts/retentionPolicy';
import {
  SESSION_DRAFT_MAX_ENVELOPE_BYTES,
  type SessionDraftEnvelope,
  type SessionDraftPayload
} from '@shared/sessionDrafts/types';
import { normalizeSessionDraftPageUrl } from '@shared/sessionDrafts/pageIdentity';
import { SessionDraftPayloadSchema } from '@shared/sessionDrafts/schemas';

// Limit decompression work independently from the persisted envelope size.
const maxDecodedBytes = 32 * 1024 * 1024;
// Keep the existing reserve for store-generated fields (lease, revision,
// timestamps and page key). Variable-length metadata consumes its own bytes.
const defaultTarget = SESSION_DRAFT_MAX_ENVELOPE_BYTES - 8192;
type DraftMetadata = Pick<SessionDraftEnvelope, 'draftId' | 'mode' | 'pageUrl' | 'pageTitle'>;
type Row = { comment?: string };
type Comments = {
  highlights?: Row[];
  captures?: Row[];
  commentDrafts?: Record<string, string>;
  notebook?: string;
  compressedComments?: string;
};

// Only compact text. Attachment references, lease checks and export receipts
// stay visible to the store. Ordinary drafts keep their original format.
function mapText<T extends Comments>(source: T, convert: (text: string) => string): T {
  // Screenshot-only legacy rows have no text slot in the archive.
  const rows = (items: Row[]) =>
    items.map((item) =>
      item.comment === undefined ? item : { ...item, comment: convert(item.comment) }
    );
  return {
    ...source,
    ...(source.highlights ? { highlights: rows(source.highlights) } : {}),
    ...(source.captures ? { captures: rows(source.captures) } : {}),
    ...(source.commentDrafts
      ? {
          commentDrafts: Object.fromEntries(
            Object.entries(source.commentDrafts).map(([id, s]) => [id, convert(s)])
          )
        }
      : {})
  };
}

export async function packLargeComments(
  payload: SessionDraftPayload,
  metadata?: DraftMetadata,
  legacyCleanup?: SessionDraftEnvelope['legacyCleanup']
): Promise<SessionDraftPayload> {
  const source: Comments = payload;
  if (typeof CompressionStream === 'undefined' || source.compressedComments !== undefined)
    return payload;
  const notebook = source.notebook;
  // A UTF-16 archive also needs room for the JSON wrapper.
  if (notebook && notebook.length * 2 >= maxDecodedBytes) return payload;
  if (
    !notebook &&
    !payload.notebookBase &&
    !payload.notebookBaseParts &&
    !source.highlights?.some((row) => row.comment) &&
    !source.captures?.some((row) => row.comment) &&
    !Object.values(source.commentDrafts ?? {}).some(Boolean)
  )
    return payload;

  // At most three UTF-8 bytes per serialized UTF-16 unit. Even fully escaped
  // title, URL, draft ID and cleanup keys take less than half the budget.
  // Avoid byte buffers, schema walks and compression for ordinary drafts.
  const json = JSON.stringify(payload);
  if (json.length * 3 < defaultTarget / 2) return payload;
  const targetBytes = metadata
    ? defaultTarget -
      measureSessionDraftValueBytes({
        draftId: metadata.draftId,
        pageTitle: metadata.pageTitle,
        pageUrl: normalizeSessionDraftPageUrl(metadata.mode, metadata.pageUrl),
        legacyCleanup
      })
    : defaultTarget;
  let bestBytes = new TextEncoder().encode(json).length;
  if (bestBytes < targetBytes || !SessionDraftPayloadSchema.safeParse(payload).success)
    return payload;

  // Only a generated baseline can be rebuilt from retained rows on reload.
  // Keep the user's body (including an intentional empty string), metadata,
  // confirmed rows and unsent edits. Legacy append-only notes have no base.
  let best = payload;
  function consider(candidate: SessionDraftPayload) {
    const size = measureSessionDraftValueBytes(candidate);
    if (size < bestBytes) {
      bestBytes = size;
      best = candidate;
    }
    return bestBytes < targetBytes;
  }
  const canDetach =
    typeof notebook === 'string' &&
    (payload.mode === 'reader' || payload.mode === 'video') &&
    (payload.notebookBase || payload.notebookBaseParts);
  function detached(candidate: SessionDraftPayload) {
    const fields = { ...candidate };
    delete fields.notebookBaseParts;
    const meta = fields.notebookMeta;
    fields.notebookBase = '';
    fields.notebookMeta = { ...(meta && typeof meta === 'object' ? meta : {}), detached: true };
    return fields;
  }

  // Keep cache tokens and even uncertain legacy destinations in plaintext.
  // A bare scheme in prose, followed by whitespace or EOF, has no identifier.
  const canPackNotebook = Boolean(
    notebook && !/\(aiob-attachment:|aiob-attachment:\S/u.test(notebook)
  );
  const text: string[] = [];
  let packed: SessionDraftPayload = mapText(payload, (s) => '@' + (text.push(s) - 1));
  const hasComments = text.some(Boolean);
  if (!canPackNotebook && !hasComments) {
    if (canDetach) consider(detached(payload));
    return best;
  }
  const blob = new Blob([JSON.stringify(text)]);
  if (blob.size > maxDecodedBytes) return payload;

  // Removing the comment array (including delimiters) underestimates the
  // bytes left visible. Even a fully escaped notebook costs at most six
  // bytes per code unit, plus its JSON field. When neither archive can fit,
  // detach first so the same large rows only need to be compressed once.
  if (canDetach && bestBytes - blob.size - (notebook?.length ?? 0) * 6 - 16 >= targetBytes) {
    if (consider(detached(payload))) return best;
    packed = detached(packed);
  }
  const visibleFloor = bestBytes - blob.size;
  const legacy = async () => consider({ ...packed, compressedComments: await gzip(blob) });
  const skipLegacy = canPackNotebook && (!hasComments || visibleFloor >= targetBytes);
  if (!skipLegacy && (await legacy())) return best;

  // The notebook and the list can differ by one edit. Keep both versions
  // independent without duplicating their common text.
  let encode: ReturnType<typeof textRangeEncoder> | undefined;
  const values = text.map((value) => {
    if (!notebook || value.length < 4096) return value;
    const start = notebook.indexOf(value);
    if (start >= 0) return [start, value.length];
    encode ??= textRangeEncoder(notebook);
    const parts = encode(value);
    return JSON.stringify(parts).length < value.length ? { parts } : value;
  });
  const compact = async (includeNotebook: boolean) => {
    const body = JSON.stringify({ ...(includeNotebook ? { notebook } : {}), values });
    if (body.length * 2 > maxDecodedBytes) return false;
    const bytes = new DataView(new ArrayBuffer(body.length * 2));
    for (let i = 0; i < body.length; i++) bytes.setUint16(i * 2, body.charCodeAt(i), true);
    const encoded = 'u:' + (await gzip(new Blob([bytes])));
    const candidate: SessionDraftPayload = { ...packed, compressedComments: encoded };
    if (includeNotebook) delete candidate.notebook;
    return consider(candidate);
  };
  if (!skipLegacy && (await compact(false))) return best;
  if (canPackNotebook && (await compact(true))) return best;
  // When only the safety reserve is at risk, a plaintext notebook can
  // still fit the hard limit even if the combined archive expanded.
  if (skipLegacy && hasComments && visibleFloor < SESSION_DRAFT_MAX_ENVELOPE_BYTES) {
    await legacy();
    await compact(false);
  }
  if (canDetach && bestBytes >= targetBytes) consider(detached(best));
  return best;
}

async function gzip(blob: Blob) {
  const stream = blob.stream().pipeThrough(new CompressionStream('gzip'));
  const data = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = '';
  for (let i = 0; i < data.length; i += 8192)
    binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(binary);
}

export async function unpackLargeComments<T extends Comments>(source: T): Promise<T> {
  const packed = source.compressedComments;
  if (typeof packed !== 'string') return source;
  const compact = packed.startsWith('u:');
  const data = Uint8Array.from(atob(compact ? packed.slice(2) : packed), (c) => c.charCodeAt(0));
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  let size = 0;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > maxDecodedBytes) {
      await reader.cancel();
      throw new Error('INVALID_COMMENT_ARCHIVE');
    }
    chunks.push(new Uint8Array(part.value));
  }
  const json = new TextDecoder(compact ? 'utf-16le' : 'utf-8', { fatal: true }).decode(
    await new Blob(chunks).arrayBuffer()
  );
  const span = z.tuple([z.number().int().nonnegative(), z.number().int().positive()]);
  const delta = z.object({ parts: z.array(z.union([z.string(), span])) });
  const archive = compact
    ? z
        .object({
          values: z.array(z.union([z.string(), span, delta])),
          notebook: z.string().optional()
        })
        .parse(JSON.parse(json))
    : { values: z.array(z.string()).parse(JSON.parse(json)) };
  const { values } = archive;
  const notebook = archive.notebook ?? source.notebook;
  let restored = 0;
  const expanded = mapText(source, (s) => {
    if (!/^@\d+$/u.test(s)) return s;
    const value = values[Number(s.slice(1))];
    if (value === undefined) throw new Error('INVALID_COMMENT_REFERENCE');
    if (typeof value !== 'string' && !Array.isArray(value)) {
      const decoded =
        notebook && expandTextRanges(value.parts, notebook, maxDecodedBytes - restored);
      if (!decoded) throw new Error('INVALID_COMMENT_REFERENCE');
      restored += decoded.length;
      return decoded;
    }
    restored += typeof value === 'string' ? value.length : value[1];
    if (restored > maxDecodedBytes) throw new Error('INVALID_COMMENT_ARCHIVE');
    if (typeof value === 'string') return value;
    const [at, length] = value;
    if (!notebook || at + length > notebook.length) throw new Error('INVALID_COMMENT_REFERENCE');
    return notebook.slice(at, at + length);
  });
  if (archive.notebook !== undefined) expanded.notebook = archive.notebook;
  delete expanded.compressedComments;
  if (!SessionDraftPayloadSchema.safeParse(expanded).success)
    throw new Error('INVALID_COMMENT_PAYLOAD');
  return expanded;
}
