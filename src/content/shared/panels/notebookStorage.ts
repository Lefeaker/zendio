import { notebookPayloadSchema } from '@shared/sessionDrafts/notebook';
import { SESSION_DRAFT_MAX_ENVELOPE_BYTES } from '@shared/sessionDrafts/types';
import { frameToken, replaceFrameSlots } from './notebookFrames';
import { notebookFields, type NotebookDraft } from './notebookDocument';

// Keep the user's Markdown readable. Only the generated baseline may refer to
// ranges in it. No dictionaries or page access are needed to recover a draft.
type Fragment = string | [number, number];
const block = 128;
function encode(base: string, text: string) {
  const positions = new Map<string, number>();
  for (let i = 0; i + block <= text.length; i += block) {
    const chunk = text.slice(i, i + block);
    if (!positions.has(chunk)) positions.set(chunk, i);
  }
  const result: Fragment[] = [];
  let start = 0;
  for (let i = 0; i + block <= base.length; ) {
    const at = positions.get(base.slice(i, i + block));
    if (at === undefined) {
      i++;
      continue;
    }
    if (i > start) result.push(base.slice(start, i));
    let length = block;
    while (i + length < base.length && text[at + length] === base[i + length]) length++;
    result.push([at, length]);
    i += length;
    start = i;
  }
  if (start < base.length) result.push(base.slice(start));
  return result;
}

export function storedNotebook(
  draft: NotebookDraft,
  kept = 0,
  total = 0,
  droppedFrameIds?: string[]
) {
  const fields = notebookFields(draft);
  if (kept < total && fields.notebook !== undefined) {
    fields.notebookMeta = { ...fields.notebookMeta, limited: [kept, total] };
    if (droppedFrameIds?.length) {
      const dropped = new Set(droppedFrameIds.map(frameToken));
      const trim = (text: string) =>
        replaceFrameSlots(text, (slot) => (dropped.has(slot) ? '' : undefined));
      fields.notebook = trim(fields.notebook);
      if (fields.notebookBase) fields.notebookBase = trim(fields.notebookBase);
    }
  }
  if (!('notebookBase' in fields)) return fields;
  const { notebook, notebookBase, ...other } = fields;
  if (!notebookBase || notebookBase.length < 8192 || notebook === undefined) return fields;
  const parts =
    notebookBase.length <= 2 * 1024 * 1024 && notebook ? encode(notebookBase, notebook) : undefined;
  const packed =
    parts && JSON.stringify(parts).length < notebookBase.length
      ? { notebook, notebookBaseParts: parts, ...other }
      : fields;
  // Never strand a small user replacement behind a large, non-overlapping
  // generated baseline. The edited body remains authoritative after restore.
  if (
    new TextEncoder().encode(JSON.stringify(packed)).length > SESSION_DRAFT_MAX_ENVELOPE_BYTES &&
    new TextEncoder().encode(notebook).length < SESSION_DRAFT_MAX_ENVELOPE_BYTES
  )
    return {
      notebook,
      notebookBase: '',
      notebookMeta: { ...other.notebookMeta, detached: true as const }
    };
  return packed;
}

export function restoreNotebook(
  draft: NotebookDraft & { notebookBaseParts?: Fragment[] | undefined }
) {
  const parsed = notebookPayloadSchema.safeParse(draft);
  if (!parsed.success)
    return typeof draft.notebook === 'string'
      ? notebookFields({
          notebook: draft.notebook,
          notebookBase: '',
          notebookMeta: { detached: true }
        })
      : notebookFields({});
  if (draft.notebookBase !== undefined && parsed.data.notebookBase === undefined)
    return notebookFields({
      notebook: parsed.data.notebook,
      notebookBase: '',
      notebookMeta: { ...parsed.data.notebookMeta, detached: true }
    });
  draft = parsed.data;
  const { notebook, notebookBaseParts: parts } = parsed.data;
  if (typeof notebook !== 'string' || draft.notebookBase !== undefined || !Array.isArray(parts))
    return notebookFields(draft);
  let length = 0;
  const decoded: string[] = [];
  for (const part of parts) {
    if (typeof part === 'string') {
      length += part.length;
      if (length > 2 * 1024 * 1024) break;
      decoded.push(part);
    } else if (Array.isArray(part) && part.length === 2) {
      const [at, size] = part;
      if (
        typeof at !== 'number' ||
        typeof size !== 'number' ||
        !Number.isSafeInteger(at) ||
        !Number.isSafeInteger(size) ||
        at < 0 ||
        size < block ||
        at + size > notebook.length
      )
        break;
      length += size;
      if (length > 2 * 1024 * 1024) break;
      decoded.push(notebook.slice(at, at + size));
    } else break;
  }
  // Corrupt metadata must not discard the user's text or turn it into an appended note.
  if (!parts.length || decoded.length !== parts.length)
    return notebookFields({
      notebook,
      notebookBase: '',
      notebookMeta: { ...draft.notebookMeta, detached: true }
    });
  return notebookFields({ ...draft, notebookBase: decoded.join('') });
}
