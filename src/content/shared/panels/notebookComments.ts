import { replaceFrameSlots } from './notebookFrames';
import { linkedNotes } from './notebookSyntax';
import { noteBlocks } from './readerAnnotations';
// Project edits only for generated, addressable annotations. Keep prose separate.
const definition = /^\[\^(\d+)\]: (.*(?:\n {4}.*)*)/gmu;
const timestamp = /^([^\n]+)\n\t!\[Screenshot\]\(zendio-frame:([^\n)]+)\)$/gmu;
const link = /^\d+\. \[\d+:[\d:]+\]\(.+?\)/u;

export function projectComments(
  text: string,
  base: string,
  ids: string[],
  update: (id: string, value: string) => void,
  video = false
) {
  let result = base;
  if (ids.length && text.includes('[^')) {
    const lines = text.split('\n');
    const edited = noteBlocks(lines, linkedNotes(lines, base.split('\n')));
    result = base.replace(definition, (line: string, n: string, comment: string) => {
      const value = edited.get(n)?.text.slice(n.length + 5);
      const id = ids[Number(n) - 1];
      if (!id || value === undefined || comment === value) return line;
      update(id, value.replace(/\n {4}/gu, '\n'));
      return '[^' + n + ']: ' + value;
    });
  }
  if (!video) return result;
  const comments = new Map<string, string | null>();
  const active = new Set<number>();
  replaceFrameSlots(text, (_token, indent, index) => {
    if (indent) active.add(index);
    return undefined;
  });
  for (const match of text.matchAll(timestamp)) {
    const [, row, slot] = match;
    if (!row || !slot || !active.has(match.index + row.length)) continue;
    comments.set(slot, comments.has(slot) ? null : row);
  }
  return result.replace(timestamp, (line: string, row: string, slot: string) => {
    const edited = comments.get(slot);
    if (!edited || edited === row) return line;
    const prefix = link.exec(row)?.[0] ?? '';
    const editedPrefix = link.exec(edited)?.[0] ?? '';
    // Undo restores the generated link and its baseline together.
    if (prefix && !editedPrefix && row.slice(prefix.length).trim() === edited)
      return edited + line.slice(row.length);
    if (!prefix && editedPrefix && edited.slice(editedPrefix.length).trim() === row)
      return edited + line.slice(row.length);
    if (prefix !== editedPrefix) return line;
    let id: string;
    try {
      id = decodeURIComponent(slot);
    } catch {
      return line;
    }
    update(id, edited.slice(prefix.length).trim());
    return edited + line.slice(row.length);
  });
}
