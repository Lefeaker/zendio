import { codeLines } from './notebookSyntax';
import { attachmentCodeSpanEnds } from '@shared/attachments/clipAttachmentMarkdown';

export function frameToken(id: string) {
  return (
    '![Screenshot](zendio-frame:' +
    encodeURIComponent(id).replaceAll('(', '%28').replaceAll(')', '%29') +
    ')'
  );
}

// Only producer slots outside code are media. Return undefined to preserve a literal.
export function replaceFrameSlots(
  markdown: string,
  replace: (token: string, indent: string, index: number) => string | undefined
) {
  if (!markdown.includes('zendio-frame:')) return markdown;
  const code = attachmentCodeSpanEnds(markdown, { start: 0, end: markdown.length });
  let fence = '';
  let through = 0;
  return markdown.replace(
    /^ {0,3}(`{3,}|~{3,})[^\n]*|`+|(\n\t|^\t)?(!\[Screenshot\]\(zendio-frame:[^)\n]*\))/gmu,
    (
      original: string,
      marker: string | undefined,
      indent: string | undefined,
      token: string | undefined,
      index: number
    ) => {
      if (index < through) return original;
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence) && original.trim() === marker) fence = '';
        return original;
      }
      if (fence || markdown[index - 1] === '\\') return original;
      if (!token) {
        through = code.get(index) ?? 0;
        return original;
      }
      return replace(token, indent ?? '', index) ?? original;
    }
  );
}

// Treat a timestamp and all its continuation lines as one editable row.
// Keep the frame itself separate: it is the stable ID even for equal URLs.
export const timestampPrefix = /^\d+\. \[(?:P(?:\d{1,4}|\?) )?\d+:[\d:]+\]\(.+?\)/u;

export type NotebookEdit = { before: string; from: number; to: number; value: string };

// Match the previous complete row immediately before its own slot. The edit
// must stay inside that row, including an insertion at its right boundary.
function editedFrameStart(
  edit: NotebookEdit,
  markdown: string,
  slot: string,
  end: number,
  original: string
) {
  const { before, from, to, value } = edit;
  const oldEnd = end - (value.length - (to - from));
  const start = oldEnd - original.length;
  if (start < 0 || from < start || to > oldEnd || (start > 0 && before[start - 1] !== '\n')) return;
  if (!before.startsWith(original + '\n\t' + slot, start)) return;
  if (markdown.slice(start, end) !== before.slice(start, from) + value + before.slice(to, oldEnd))
    return;
  return start;
}

export function notebookRows(markdown: string, generated?: string[], edit?: NotebookEdit) {
  if (!markdown.includes('zendio-frame:')) return markdown.split('\n');
  const originals = new Map<string, string>();
  generated?.forEach((row, i) => {
    const slot = generated[i + 1];
    if (slot?.startsWith('\t![Screenshot](zendio-frame:')) originals.set(slot, row);
  });
  const rows: string[] = [];
  let offset = 0;
  replaceFrameSlots(markdown, (token, indent, index) => {
    if (indent !== '\n\t' || (markdown[index + indent.length + token.length] ?? '\n') !== '\n')
      return;
    const original = originals.get('\t' + token);
    const owned =
      edit && original !== undefined
        ? editedFrameStart(edit, markdown, token, index, original)
        : undefined;
    const block = markdown.slice(offset, index).split('\n');
    const start =
      owned !== undefined && owned >= offset
        ? block.length - markdown.slice(owned, index).split('\n').length
        : commentStart(block, original, offset === 0);
    if (start < block.length)
      block.splice(start, block.length - start, block.slice(start).join('\n'));
    else block.push(''); // Ambiguous prefixes cannot claim the line above the slot.
    for (const line of block) rows.push(line);
    rows.push('\t' + token);
    offset = index + indent.length + token.length + 1;
    return undefined;
  });
  if (offset <= markdown.length)
    for (const line of markdown.slice(offset).split('\n')) rows.push(line);
  return rows;
}

// A generated block begins after the section heading or the previous
// frame's blank separator. Hiding a link must not turn continuation lines
// (including numbered links) into separate captures.
function commentStart(lines: string[], original: string | undefined, first: boolean) {
  const heading = first
    ? lines.findIndex((line, i) => line.startsWith('## ') && lines[i + 1] === '')
    : -1;
  const boundary = heading >= 0 ? heading + 2 : lines[0] === '' ? 1 : 0;
  if (original === undefined) return boundary;
  // On reload and list replacement, prefer the complete row, including
  // its generated prefix. A matching comment tail alone is not a boundary.
  const prior = original.split('\n');
  const at = lines.length - prior.length;
  if (at >= 0 && prior.every((line, i) => lines[at + i] === line)) return at;
  const prefix = timestampPrefix.exec(original)?.[0];
  const comment = prefix ? original.slice(prefix.length).trimStart() : original;
  const parts = comment.split('\n');
  const suffix = lines.length - parts.length;
  if (prefix) {
    const code = codeLines(lines);
    const matches = lines.flatMap((line, i) =>
      !code.has(i) && line.startsWith(prefix) ? [i] : []
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return lines.length;
  }
  if (suffix >= 0 && parts.every((part, i) => lines[suffix + i] === part)) return suffix;
  if (suffix > boundary) {
    const line = lines[suffix] ?? '';
    const undo = timestampPrefix.exec(line)?.[0];
    if (
      !prefix &&
      undo &&
      [line.slice(undo.length).trimStart(), ...lines.slice(suffix + 1)].join('\n') === original
    )
      return suffix;
    if (lines[suffix] === parts[0]) return suffix;
  }
  return boundary;
}
