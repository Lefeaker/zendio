// Ignore fenced examples while matching generated entries. Only a matching
// highlight and one unambiguous definition give a number its notebook identity.
export function codeLines(lines: readonly string[]) {
  const code = new Set<number>();
  let fence = '';
  lines.forEach((line, index) => {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      code.add(index);
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
    } else if (marker) {
      fence = marker;
      code.add(index);
    }
  });
  return code;
}

const anchored = /(?<!\\)(==(?:(?!==).)+==)[ \t]*\[\^(\d+)\]/gu;
function anchors(lines: readonly string[], code: Set<number>) {
  const result = new Map<string, string>();
  lines.forEach((line, i) => {
    if (code.has(i)) return;
    for (const match of line.matchAll(anchored)) {
      const n = match[2];
      if (n && match[1]) result.set(n, result.has(n) ? '' : match[1]);
    }
  });
  return result;
}
export function linkedNotes(
  lines: readonly string[],
  generated: readonly string[],
  code = codeLines(lines)
) {
  const expected = anchors(generated, codeLines(generated));
  const matching = anchors(lines, code);
  const linked = new Set<string>();
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    if (code.has(i)) return;
    const n = /^\[\^(\d+)\]: /u.exec(line)?.[1];
    if (!n) return;
    if (seen.has(n)) linked.delete(n);
    else if (matching.get(n) && expected.get(n) === matching.get(n)) linked.add(n);
    seen.add(n);
  });
  return linked;
}

export function protectNotebookLines(lines: string[], generated: string[]) {
  const protectedLines = new Map<number, string>();
  const code = codeLines(lines);
  const ids = linkedNotes(lines, generated, code);
  let unlinked = false;
  lines.forEach((line, i) => {
    const n = /^\[\^(\d+)\]: /u.exec(line)?.[1];
    if (!line.startsWith('    ')) unlinked = Boolean(n && !ids.has(n));
    if (code.has(i) || unlinked) {
      protectedLines.set(i, line);
      lines[i] = '';
    }
  });
  return () => {
    for (const [index, line] of protectedLines) lines[index] = line;
  };
}

export const inlineMarkPattern = /(\x60+).*?\1|(?<!\\)(==(?:(?!==).)+==)(?:[ \t]*\[\^(\d+)\])?/gu;
