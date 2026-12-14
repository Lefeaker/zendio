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

export function storedNotebook(draft: NotebookDraft) {
  const fields = notebookFields(draft);
  if (!('notebookBase' in fields)) return fields;
  const { notebook, notebookBase, ...other } = fields;
  if (
    !notebook ||
    !notebookBase ||
    notebookBase.length < 8192 ||
    notebookBase.length > 2 * 1024 * 1024
  )
    return fields;
  const notebookBaseParts = encode(notebookBase, notebook);
  if (JSON.stringify(notebookBaseParts).length >= notebookBase.length) return fields;
  return { notebook, notebookBaseParts, ...other };
}

export function restoreNotebook(
  draft: NotebookDraft & { notebookBaseParts?: Fragment[] | undefined }
) {
  const { notebook, notebookBaseParts: parts } = draft;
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
  return notebookFields({
    ...draft,
    notebookBase: decoded.length === parts.length ? decoded.join('') : ''
  });
}
