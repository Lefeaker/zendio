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
export function notebookRows(markdown: string) {
  if (!markdown.includes('zendio-frame:')) return markdown.split('\n');
  const rows: string[] = [];
  let offset = 0;
  replaceFrameSlots(markdown, (token, indent, index) => {
    if (indent !== '\n\t' || (markdown[index + indent.length + token.length] ?? '\n') !== '\n')
      return;
    const block = markdown.slice(offset, index).split('\n');
    let start = block.length - 1;
    while (start >= 0 && !/^\d+\. \[\d+:[\d:]+\]\(.+?\)/u.test(block[start] ?? '')) start--;
    if (start >= 0) block.splice(start, block.length - start, block.slice(start).join('\n'));
    for (const line of block) rows.push(line);
    rows.push('\t' + token);
    offset = index + indent.length + token.length + 1;
    return undefined;
  });
  if (offset <= markdown.length)
    for (const line of markdown.slice(offset).split('\n')) rows.push(line);
  return rows;
}
