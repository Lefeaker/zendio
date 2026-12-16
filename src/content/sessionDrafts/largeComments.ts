import { z } from 'zod';
import {
  SESSION_DRAFT_MAX_ENVELOPE_BYTES,
  type SessionDraftPayload
} from '@shared/sessionDrafts/types';
import { SessionDraftPayloadSchema } from '@shared/sessionDrafts/schemas';

// Limit decompression work independently from the persisted envelope size.
const maxDecodedBytes = 32 * 1024 * 1024;
type Row = { comment: string };
type Comments = {
  highlights?: Row[];
  captures?: Row[];
  commentDrafts?: Record<string, string>;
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
  if (
    !comments.some((s) => typeof s === 'string' && s.length >= 4096) ||
    typeof CompressionStream === 'undefined' ||
    new TextEncoder().encode(JSON.stringify(payload)).length <
      SESSION_DRAFT_MAX_ENVELOPE_BYTES - 8192 ||
    !SessionDraftPayloadSchema.safeParse(payload).success
  )
    return payload;
  const text: string[] = [];
  const packed = mapText(source, (s) => '@' + (text.push(s) - 1));
  const body = JSON.stringify(text);
  const blob = new Blob([body]);
  if (blob.size > maxDecodedBytes) return payload;
  const stream = blob.stream().pipeThrough(new CompressionStream('gzip'));
  const data = new Uint8Array(await new Response(stream).arrayBuffer());
  if (data.length > SESSION_DRAFT_MAX_ENVELOPE_BYTES) return payload;
  let binary = '';
  for (let i = 0; i < data.length; i += 8192)
    binary += String.fromCharCode(...data.subarray(i, i + 8192));
  const encoded = btoa(binary);
  return { ...payload, ...packed, compressedComments: encoded };
}

export async function unpackLargeComments<T extends Comments>(source: T): Promise<T> {
  const packed = source.compressedComments;
  if (typeof packed !== 'string') return source;
  const data = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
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
  const values = z.array(z.string()).parse(JSON.parse(await new Blob(chunks).text()));
  const expanded = mapText(source, (s) => {
    if (!/^@\d+$/u.test(s)) return s;
    const value = values[Number(s.slice(1))];
    if (typeof value !== 'string') throw new Error('INVALID_COMMENT_REFERENCE');
    return value;
  });
  delete expanded.compressedComments;
  if (!SessionDraftPayloadSchema.safeParse(expanded).success)
    throw new Error('INVALID_COMMENT_PAYLOAD');
  return expanded;
}
