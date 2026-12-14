/** An absent base denotes pre-editor drafts, where notebook was an appended note. */
export interface NotebookDraft {
  notebook?: string | undefined;
  notebookBase?: string | undefined;
}

export function notebookFields({ notebook, notebookBase }: NotebookDraft) {
  if (typeof notebookBase === 'string') return { notebook: notebook ?? '', notebookBase };
  return notebook ? { notebook } : {};
}

export function splitMarkdown(markdown: string) {
  const end = markdown.startsWith('---\n') ? markdown.indexOf('\n---\n', 3) : -1;
  if (end < 0) return { prefix: '', body: markdown };
  const boundary = end + 5 + Number(markdown[end + 5] === '\n');
  return { prefix: markdown.slice(0, boundary), body: markdown.slice(boundary) };
}

function indexLines(
  lines: string[],
  normalize: (line: string, next?: string) => string = (line) => line
) {
  const index = new Map<string, number[]>();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line === undefined) continue;
    const label = normalize(line, lines[i + 1]);
    const positions = index.get(label) ?? [];
    positions.push(i);
    index.set(label, positions);
  }
  return index;
}

function key(line: string, next?: string) {
  // Identical timestamp rows must reconcile against their own frame slot.
  if (/^\d+\. \[\d+:/u.test(line) && next?.startsWith('\t![Screenshot](zendio-frame:')) {
    return line.slice(line.indexOf('[')) + '\n' + next;
  }
  return line.replace(/^\d+\. (?=\[\d+:)/u, '').replace(/\[\^\d+\]/gu, '[^]');
}

// Keep edits to the body. Apply new list items and updates to unedited lines only.
// Equal lines are consumed in order, so repeated clippings remain distinct.
export function notebookBody(source: string, draft: NotebookDraft) {
  const { notebook: edited = '', notebookBase: previous } = draft;
  if (previous === undefined) return [source, edited].filter(Boolean).join('\n\n');
  if (previous === source) return edited;
  if (previous === edited) return source;
  if (!previous) return [edited, source].filter(Boolean).join('\n\n');
  const lines = edited.split('\n');
  const old = previous.split('\n').filter(Boolean);
  const next = source.split('\n').filter(Boolean);
  const seen = new Set<number>();
  const sourceIndex = indexLines(old, key);
  const bodyIndex = indexLines(lines);
  const additions: string[] = [];
  const locations = old.map((line) => bodyIndex.get(line)?.pop() ?? -1);
  for (const [n, line] of next.entries()) {
    const pos = sourceIndex.get(key(line, next[n + 1]))?.pop() ?? -1;
    if (pos < 0) {
      additions.push(line);
      continue;
    }
    seen.add(pos);
    const i = locations[pos] ?? -1;
    if (i >= 0) lines[i] = line;
  }
  const removed = old.flatMap((line, i) => (seen.has(i) ? [] : [line]));
  const updating = removed.length === additions.length;
  let cursor = 0;
  for (const [i, index] of locations.entries()) {
    if (seen.has(i)) continue;
    const replacement = updating ? additions[cursor++] : undefined;
    if (index < 0) continue;
    lines[index] = replacement ?? '';
  }
  const extra = additions
    .slice(cursor)
    .join('\n\n')
    .replace(/\n\n\t!\[Screenshot\]\(zendio-frame:/gu, '\n\t![Screenshot](zendio-frame:');
  return [lines.join('\n').trimEnd(), extra].filter(Boolean).join('\n\n');
}

export function notebookModel(
  state: { notebook: string; notebookBase: string | undefined },
  source: () => Promise<string>,
  changed: () => void
) {
  return {
    read: () => notebookFields(state),
    source,
    write(notebook: string, notebookBase: string) {
      state.notebook = notebook;
      state.notebookBase = notebookBase;
      changed();
    }
  };
}
