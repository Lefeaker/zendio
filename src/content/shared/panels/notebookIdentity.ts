import { linkedNotes, codeLines, inlineMarkPattern } from './notebookSyntax';
// The full article already contains this clipping inline. Its first list
// comment adds a reference to that mark, not a second clipping.
export function attachInlineNote(lines: string[], old: string | undefined, next: string) {
  const mark = /^- (==.+?==) {4}\[\]\(/u.exec(old ?? '')?.[1];
  const ref = /==[ \t]*(\[\^\d+\]) {4}\[\]\(/u.exec(next)?.[1];
  if (!mark || !ref) return;
  let found = -1;
  for (const [i, line] of lines.entries()) {
    const start = line.indexOf(mark);
    if (start < 0) continue;
    if (
      found !== -1 ||
      start !== line.lastIndexOf(mark) ||
      /^[ \t]*\[\^/u.test(line.slice(start + mark.length))
    )
      return;
    found = i;
  }
  const line = lines[found];
  if (line !== undefined) lines[found] = line.replace(mark, () => mark + ref);
}
// An edited full article stores its marks inline, but its baseline consists
// of generated list entries. Remove the delimiters, never the article text.
// Caller has protected fenced code and independent definitions.
export function clearDeletedInlineMarks(
  lines: string[],
  old: string[],
  next: string[],
  previousIds?: string[],
  currentIds?: string[]
) {
  const kept = new Set<string>();
  const unlabeled = new Set<string>();
  for (const row of next) {
    kept.add(notebookLineKey(row));
    if (!/==[ \t]*\[\^\d+\]/u.test(row)) unlabeled.add(notebookLineKey(row));
  }
  const removed = new Set<string>();
  const owned = linkedNotes(lines, old);
  for (const row of old) {
    const match = /^- (==.+?==)(?:[ \t]*\[\^(\d+)\])? {4}\[\]\(/u.exec(row);
    if (!match) continue;
    const [, mark, id] = match;
    if (!mark || (id && !owned.has(id))) continue;
    const key = notebookLineKey(row);
    const priorId = id && previousIds?.[Number(id) - 1];
    // Clearing a comment leaves the highlight. Repeated quotes with comments
    // can share a locator, so prefer the stable capture ID where available.
    if (priorId && currentIds ? currentIds.includes(priorId) || unlabeled.has(key) : kept.has(key))
      continue;
    removed.add(mark + (id ? '[^' + id + ']' : ''));
  }
  if (!removed.size) return;
  // Drafts predating inline IDs cannot distinguish a handwritten copy.
  // Only unwrap a legacy token if there is a single possible owner.
  const unique = new Map<string, { line: number; column: number } | null>();
  for (const [i, line] of lines.entries()) {
    if (line.includes('    [](') || line.startsWith('[^')) continue;
    for (const match of line.matchAll(inlineMarkPattern)) {
      const [, literal, mark, id] = match;
      if (literal || !mark) continue;
      const key = mark + (id ? '[^' + id + ']' : '');
      if (removed.has(key))
        unique.set(key, unique.has(key) ? null : { line: i, column: match.index });
    }
  }
  lines.forEach((line, i) => {
    lines[i] = line.replace(
      inlineMarkPattern,
      (
        token: string,
        code: string | undefined,
        mark: string,
        id: string | undefined,
        column: number
      ) => {
        if (code) return token;
        const owner = unique.get(mark + (id ? '[^' + id + ']' : ''));
        return owner?.line === i && owner.column === column ? mark.slice(2, -2) : token;
      }
    );
  });
}

// Numbers are presentation. Preserve identity across reordering, including identical highlights.
const reference = /==[ \t]*\[\^(\d+)\]/gu;
const frame = /^\t!\[Screenshot\]\(zendio-frame:[^)]+\)$/u;
const timestamp = /^\d+\. \[(?:P(?:\d{1,4}|\?) )?\d+:[\d:]+\]\(.+?\) ?/u;

function footnotes(lines: string[], ids?: string[]) {
  const identities = new Map<string, string>();
  const code = codeLines(lines);
  for (const [i, line] of lines.entries()) {
    if (code.has(i)) continue;
    for (const match of line.matchAll(reference)) {
      const number = match[1];
      if (!number) continue;
      // Legacy drafts have no ID table. Match the generated highlight and locator.
      identities.set(number, ids?.[Number(number) - 1] || line.replace(/\[\^\d+\]/gu, '[^]'));
    }
  }
  return identities;
}

function frameRows(lines: string[]) {
  const rows = new Map<string, number>();
  lines.forEach((line, i) => {
    if (frame.test(line) && i && timestamp.test(lines[i - 1] ?? '')) rows.set(line, i - 1);
  });
  return rows;
}

export function reconcileNotebookIdentities(
  old: string[],
  next: string[],
  lines: string[],
  previousIds?: string[],
  currentIds?: string[]
) {
  const before = frameRows(old);
  const after = frameRows(next);
  const edited = frameRows(lines);
  const slots = new Set(next.filter((line) => frame.test(line)));
  for (const [slot, index] of before) {
    const original = old[index];
    if (original === undefined) continue;
    if (!after.has(slot) && slots.has(slot)) {
      // The editor has already removed the link. Rebase the baseline on the
      // surviving comment so it is not appended again as a new capture.
      old[index] = original.replace(timestamp, '');
      continue;
    }
    const pos = edited.get(slot);
    if (pos === undefined) continue;
    const changed = lines[pos];
    if (changed === undefined) continue;
    const target = after.get(slot);
    if (target === undefined) {
      // Detach handwritten text. Never transfer a deleted link to a new capture.
      lines[pos] = changed === original ? '' : changed.replace(timestamp, '');
      old[index] = '';
    } else {
      const replacement = next[target];
      if (replacement === undefined) continue;
      if (changed !== original) {
        lines[pos] = changed.replace(/^\d+\. /u, replacement.match(/^\d+\. /u)?.[0] ?? '');
      }
    }
  }

  const useIds = previousIds !== undefined && currentIds !== undefined;
  const from = footnotes(old, useIds ? previousIds : undefined);
  const to = footnotes(next, useIds ? currentIds : undefined);
  const targets = new Map<string, string[]>();
  for (const [number, id] of to) {
    const matches = targets.get(id) ?? [];
    matches.push(number);
    targets.set(id, matches);
  }
  const renumber = new Map<string, string | undefined>();
  for (const [number, id] of from) renumber.set(number, targets.get(id)?.shift());
  if (from.size) {
    const owned = linkedNotes(lines, old);
    const definitions = new Set(old.filter((line) => /^\[\^\d+\]: /u.test(line)));
    for (const rows of [lines, old]) {
      const code = codeLines(rows);
      rows.forEach((line, i) => {
        if (code.has(i)) return;
        const definition = /^\[\^(\d+)\]: /u.exec(line)?.[1];
        if (definition && renumber.has(definition) && !renumber.get(definition)) {
          rows[i] = definitions.has(line) ? '' : line.slice(definition.length + 5);
          return;
        }
        rows[i] = line.replace(
          /(^|==[ \t]*)\[\^(\d+)\](: )?/gu,
          (token: string, prefix: string, n: string, colon?: string) => {
            if ((rows === lines && !owned.has(n)) || !renumber.has(n) || (!prefix && !colon))
              return token;
            const mapped = renumber.get(n);
            if (mapped) return prefix + '[^' + mapped + ']' + (colon ?? '');
            return prefix.trimEnd();
          }
        );
      });
    }
  }
  return before.size > 0 || slots.size > 0 || from.size > 0 || to.size > 0;
}

export function notebookLineKey(line: string, next?: string) {
  if (next && frame.test(next) && !frame.test(line) && !line.startsWith('## '))
    return next + '\nlink';
  if (line.startsWith('- ==') && line.includes('    []('))
    return line.replace(/(==)[ \t]*\[\^\d+\](?= {4}\[\]\()/u, '$1');
  return /^\[\^\d+\]: /u.exec(line)?.[0] ?? line;
}
