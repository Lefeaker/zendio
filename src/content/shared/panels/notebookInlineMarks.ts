import { inlineMarkPattern } from './notebookSyntax';
import type { InlineMarks } from '@shared/sessionDrafts/notebook';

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
    // A whole-editor replacement can leave an entire owned line intact.
    // Require the same line boundaries and unique token on both sides.
    if (from === 0 && to === before.length && (start === 0 || before[start - 1] === '\n')) {
      const end = before.indexOf('\n', start);
      const line = before.slice(start, end < 0 ? undefined : end);
      if (
        /^==(?:(?!==).)+==$/u.test(line) &&
        (start === 0 || after[start - 1] === '\n') &&
        after.startsWith(line, start) &&
        (after[start + line.length] ?? '\n') === '\n' &&
        [before, after].every((text) => text.indexOf(line) === text.lastIndexOf(line))
      )
        next.push([id, start]);
      continue;
    }
    if (start >= to) next.push([id, start + delta]);
    else if (start + 2 <= from) {
      const close = before.indexOf('==', start + 2);
      // An edit through either delimiter cannot transfer the ID to the
      // next syntactically plausible pair.
      if (
        close < 0 ||
        (from < close + 2 && (to > close || value.includes('==') || value.includes('\n')))
      )
        continue;
      next.push([id, start]);
    }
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
  previousIds: string[] | undefined,
  noteIds: string[] | undefined,
  positions?: InlineMarks
) {
  const active = new Set(ids);
  const at = new Map<number, string | undefined>();
  for (const [id, start] of marks) at.set(start, at.has(start) ? undefined : id);
  const numbers = new Map(noteIds?.map((id, i) => [id, i + 1]));
  const last = new Map<string, number>();
  const kept = new Map<number, Map<number, { id: string; start: number }>>();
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
          ref: string | undefined,
          column: number
        ) => {
          if (literal) return token;
          const id = at.get(offset + column);
          if (id && (!ref || previousIds?.[Number(ref) - 1] === id)) {
            if (!active.has(id)) return mark.slice(2, -2);
            last.set(id, offset + column);
            const row = kept.get(i) ?? new Map<number, { id: string; start: number }>();
            row.set(ordinal, { id, start: offset + column });
            kept.set(i, row);
          }
          ordinal++;
          return token;
        }
      );
    }
    offset += originalLines[i].length + 1;
  });
  // Existing references and definitions have now been renumbered together.
  // Attach a new one only to the final segment of its own capture.
  return () => {
    const present = new Set<string>();
    if (positions) positions.length = 0;
    offset = 0;
    lines.forEach((line, i) => {
      const row = kept.get(i);
      if (row) {
        let ordinal = 0;
        let delta = 0;
        lines[i] = line.replace(
          inlineMarkPattern,
          (
            token: string,
            literal: string | undefined,
            mark: string,
            ref: string | undefined,
            column: number
          ) => {
            if (literal) return token;
            const part = row.get(ordinal++);
            if (!part) return token;
            const { id, start } = part;
            present.add(id);
            positions?.push([id, offset + column + delta]);
            const number = numbers.get(id);
            if (!number || ref || last.get(id) !== start) return token;
            const suffix = '[^' + number + ']';
            delta += suffix.length;
            return mark + suffix;
          }
        );
      }
      offset += lines[i].length + 1;
    });
    return present;
  };
}

export function retainUnlocatedClippings(
  present: Set<string>,
  ids: string[],
  previous: string[] | undefined,
  next: string[],
  lines: string[],
  additions: string[]
) {
  // An invalidated span cannot confer ownership on a handwritten copy.
  // Keep newly annotated unlocated excerpts with their source and definition.
  for (const line of next) {
    const n = /^- ==.+?==[ \t]*\[\^(\d+)\] {4}\[\]\(/u.exec(line)?.[1];
    const id = n && ids[Number(n) - 1];
    if (
      id &&
      !present.has(id) &&
      !previous?.includes(id) &&
      !additions.includes(line) &&
      !lines.includes(line)
    )
      additions.unshift(line);
  }
}
