import { inlineMarkPattern } from './notebookSyntax';
import type { InlineMarks } from './notebookDocument';

// Track only delimiters produced by the exporter. Pasted Markdown has no
// capture identity, even when its text and surrounding punctuation are equal.
export function rebaseInlineMarks(
  marks: InlineMarks,
  before: string,
  after: string,
  from: number,
  to: number,
  value: string
): InlineMarks {
  if (!marks.length || before === after) return marks;
  const delta = after.length - before.length;
  // Definitions are displayed next to their highlights but stored at the end.
  // Use the exact editor span when possible, otherwise compare serialized bodies.
  if (before.slice(0, from) + value + before.slice(to) !== after) {
    from = 0;
    while (from < before.length && before[from] === after[from]) from++;
    to = before.length;
    while (to > from && to + delta > from && before[to - 1] === after[to + delta - 1]) to--;
  }
  const next: InlineMarks = [];
  for (const [id, start] of marks) {
    if (start >= to) next.push([id, start + delta]);
    else if (start + 2 <= from) next.push([id, start]);
  }
  return next;
}

// Merge is line preserving. Remember the surviving mark's ordinal within
// that line until footnote renumbering has finished shifting columns.
export function reconcileInlineMarks(
  lines: string[],
  originalLines: string[],
  marks: InlineMarks,
  ids: string[],
  positions?: InlineMarks
) {
  const active = new Set(ids);
  const at = new Map(marks.map(([id, start]) => [start, id]));
  const kept = new Map<number, Map<number, string>>();
  let offset = 0;
  lines.forEach((line, i) => {
    if (line.includes('==')) {
      let ordinal = 0;
      lines[i] = line.replace(
        inlineMarkPattern,
        (
          token: string,
          literal: string | undefined,
          mark: string,
          _ref: string | undefined,
          column: number
        ) => {
          if (literal) return token;
          const id = at.get(offset + column);
          if (id && !active.has(id)) return mark.slice(2, -2);
          if (id && positions) {
            const row = kept.get(i) ?? new Map<number, string>();
            row.set(ordinal, id);
            kept.set(i, row);
          }
          ordinal++;
          return token;
        }
      );
    }
    offset += originalLines[i].length + 1;
  });
  return () => {
    if (!positions) return;
    positions.length = 0;
    offset = 0;
    lines.forEach((line, i) => {
      const row = kept.get(i);
      if (row) {
        let ordinal = 0;
        for (const match of line.matchAll(inlineMarkPattern)) {
          if (match[1]) continue;
          const id = row.get(ordinal++);
          if (id) positions.push([id, offset + match.index]);
        }
      }
      offset += line.length + 1;
    });
  };
}
