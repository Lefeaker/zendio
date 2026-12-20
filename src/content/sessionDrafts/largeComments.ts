import { textRangeEncoder, expandTextRanges } from './textRanges';
import { z } from 'zod';
import { measureSessionDraftValueBytes } from '@shared/sessionDrafts/retentionPolicy';
import {
  SESSION_DRAFT_MAX_ENVELOPE_BYTES,
  type SessionDraftPayload
} from '@shared/sessionDrafts/types';
import { SessionDraftPayloadSchema } from '@shared/sessionDrafts/schemas';

// Limit decompression work independently from the persisted envelope size.
const maxDecodedBytes = 32 * 1024 * 1024;
const targetBytes = SESSION_DRAFT_MAX_ENVELOPE_BYTES - 8192;
type Row = { comment: string };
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
  const rows = (items: Row[]) => items.map((item) => ({ ...item, comment: convert(item.comment) }));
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
  payload: SessionDraftPayload
): Promise<SessionDraftPayload> {
  const source: Comments = payload;
  const comments = [...(source.highlights ?? []), ...(source.captures ?? [])]
    .map((r) => r.comment)
    .concat(Object.values(source.commentDrafts ?? {}));
  const notebook = source.notebook;
  // The background image cache scans plaintext attachment links.
  const includeNotebook =
    typeof notebook === 'string' &&
    notebook.length > targetBytes / 4 &&
    !notebook.includes('aiob-attachment:') &&
    (notebook.length >= targetBytes || measureSessionDraftValueBytes({ notebook }) >= targetBytes);
  if (
    (!includeNotebook && !comments.some((s) => typeof s === 'string' && s.length >= 4096)) ||
    typeof CompressionStream === 'undefined' ||
    (!includeNotebook && measureSessionDraftValueBytes(payload) < targetBytes) ||
    !SessionDraftPayloadSchema.safeParse(payload).success
  )
    return payload;
  const text: string[] = [];
  const packed = mapText(source, (s) => '@' + (text.push(s) - 1));
  const body = JSON.stringify(text);
  const blob = new Blob([body]);
  if (blob.size > maxDecodedBytes) return payload;
  // The legacy archive leaves the notebook in plain text. When that field alone
  // reaches the target, only build the legacy fallback if compact packing fails.
  const packLegacy = async () => ({ ...payload, ...packed, compressedComments: await gzip(blob) });
  // The UTF-16 archive also needs space for its JSON wrapper.
  if (includeNotebook && notebook.length * 2 >= maxDecodedBytes) return packLegacy();
  const legacy = includeNotebook ? undefined : await packLegacy();
  if (legacy && measureSessionDraftValueBytes(legacy) < targetBytes) return legacy;

  // Only use the new format when ordinary UTF-8 gzip would exceed the budget.
  // CJK needs two bytes per UTF-16 code unit. Mirror exact spans in the
  // notebook rather than storing a second copy of an edited annotation.
  // A list edit can leave the notebook one revision behind. Keep the two
  // versions independent without duplicating their common text.
  let encode: ReturnType<typeof textRangeEncoder> | undefined;
  const compact = JSON.stringify({
    ...(includeNotebook ? { notebook } : {}),
    values: text.map((value) => {
      if (!notebook || value.length < 4096) return value;
      const start = notebook.indexOf(value);
      if (start >= 0) return [start, value.length];
      encode ??= textRangeEncoder(notebook);
      const parts = encode(value);
      return JSON.stringify(parts).length < value.length ? { parts } : value;
    })
  });
  if (compact.length * 2 > maxDecodedBytes) return legacy ?? packLegacy();
  const bytes = new DataView(new ArrayBuffer(compact.length * 2));
  for (let i = 0; i < compact.length; i++) bytes.setUint16(i * 2, compact.charCodeAt(i), true);
  const encoded = 'u:' + (await gzip(new Blob([bytes])));
  const candidate = { ...payload, ...packed, compressedComments: encoded };
  if (includeNotebook) delete candidate.notebook;
  const size = measureSessionDraftValueBytes(candidate);
  if (size < targetBytes) return candidate;
  const fallback = legacy ?? (await packLegacy());
  return size < measureSessionDraftValueBytes(fallback) ? candidate : fallback;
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
