import { type NotebookEdit, notebookRows, timestampPrefix as link } from './notebookFrames';
import { linkedNotes, codeLines } from './notebookSyntax';
import { noteBlocks } from './readerAnnotations';
// Project edits only for generated, addressable annotations. Keep prose separate.
const definition = /^\[\^(\d+)\]: (.*(?:\n {4}.*)*)/gmu;
const slotPattern = /^\t!\[Screenshot\]\(zendio-frame:([^\n)]+)\)$/u;

export function projectComments(
  text: string,
  base: string,
  ids: string[],
  update: (id: string, value: string) => void,
  video = false,
  hiddenTimestamps?: ReadonlySet<string>,
  edit?: NotebookEdit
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
  const original = notebookRows(result);
  const rows = notebookRows(text, original, edit);
  const code = codeLines(rows);
  for (const [i, line] of rows.entries()) {
    const slot = slotPattern.exec(line)?.[1];
    const row = rows[i - 1];
    if (!slot || !row || code.has(i)) continue;
    comments.set(slot, comments.has(slot) ? null : row);
  }
  return original
    .map((row, i) => {
      const slot = slotPattern.exec(original[i + 1] ?? '')?.[1];
      if (!slot || !row) return row;
      const edited = comments.get(slot);
      if (!edited || edited === row) return row;
      let id: string;
      try {
        id = decodeURIComponent(slot);
      } catch {
        return row;
      }
      const prefix = link.exec(row)?.[0] ?? '';
      const editedPrefix = link.exec(edited)?.[0] ?? '';
      // Hiding and undoing the generated link must also work if a comment
      // itself starts with a numbered time link.
      if (prefix && row.slice(prefix.length).trim() === edited) return edited;
      if (editedPrefix && edited.slice(editedPrefix.length).trim() === row) return edited;
      if (hiddenTimestamps?.has(id)) {
        update(id, edited.trim());
        return edited;
      }
      if (prefix !== editedPrefix) return row;
      update(id, edited.slice(prefix.length).trim());
      return edited;
    })
    .join('\n');
}
