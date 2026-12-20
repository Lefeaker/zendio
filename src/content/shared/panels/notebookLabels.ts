import { codeLines, linkedNotes } from './notebookSyntax';
import type { NotebookDraft } from '@shared/sessionDrafts/notebook';

// Generated clippings keep an ID per display number. Empty entries reserve
// numbers already used by the author's own references. Never size this array
// from a user-supplied label.
const clipping = /^(- )(==.+?==)([ \t]*)\[\^(\d+)\]/u;
const definition = /^\[\^(\d+)\]: /u;

function storedMarks(note: NotebookDraft) {
  const marks = new Map<string, string>();
  if (!note.notebookFootnotes?.length) return marks;
  for (const row of note.notebookBase?.split('\n') ?? []) {
    const match = clipping.exec(row);
    const id = match && note.notebookFootnotes[Number(match[4]) - 1];
    if (id && match?.[2]) marks.set(id, match[2]);
  }
  return marks;
}

export function numberClippings(source: string, note: NotebookDraft, ids?: string[]) {
  if (!ids?.length || !note.notebook?.includes('[^') || note.notebookBase === undefined)
    return { source, ids };
  const rows = note.notebook.split('\n');
  const code = codeLines(rows);
  const linked = linkedNotes(rows, note.notebookBase.split('\n'), code);
  const reserved = new Set<string>();
  rows.forEach((line, i) => {
    if (code.has(i)) return;
    for (const m of line.matchAll(/\[\^(\d+)\]/gu)) {
      if (m[1] && !linked.has(m[1])) reserved.add(m[1]);
    }
  });
  const marks = storedMarks(note);
  const numbers: number[] = [];
  const table: string[] = [];
  for (const id of ids) {
    while (reserved.has(String(table.length + 1))) table.push('');
    numbers.push(table.push(id));
  }
  const mapped = source.split('\n').map((row) => {
    const match = clipping.exec(row);
    if (match) {
      const index = Number(match[4]) - 1;
      const id = ids[index];
      if (!id || !numbers[index]) return row;
      return (
        '- ' +
        (marks.get(id) ?? match[2]) +
        match[3] +
        '[^' +
        numbers[index] +
        ']' +
        row.slice(match[0].length)
      );
    }
    const label = definition.exec(row)?.[1];
    const num = label && numbers[Number(label) - 1];
    return num ? '[^' + num + ']: ' + row.slice(label.length + 5) : row;
  });
  return { source: mapped.join('\n'), ids: table };
}

// An edit confined to an existing mark preserves its association. Replacing
// the whole document with an unrelated note never transfers that ownership.
export function rebaseMark(base: string, before: string, from: number, to: number, value: string) {
  if (!base.includes('[^') || value.includes('\n') || value.includes('==')) return base;
  const start = before.lastIndexOf('\n', from - 1) + 1;
  const end = before.indexOf('\n', from);
  const line = before.slice(start, end === -1 ? undefined : end);
  for (const m of line.matchAll(/(==(?:(?!==).)+==)[ \t]*\[\^(\d+)\]/gu)) {
    const [, mark, n] = m;
    if (!mark || !n) continue;
    const left = start + m.index;
    if (from < left + 2 || to > left + mark.length - 2) continue;
    const edited = mark.slice(0, from - left) + value + mark.slice(to - left);
    if (edited.length <= 4 || !linkedNotes(before.split('\n'), base.split('\n')).has(n))
      return base;
    return base
      .split('\n')
      .map((row) => {
        const entry = clipping.exec(row);
        return entry?.[4] === n && entry[2] === mark
          ? '- ' + edited + row.slice(mark.length + 2)
          : row;
      })
      .join('\n');
  }
  return base;
}
