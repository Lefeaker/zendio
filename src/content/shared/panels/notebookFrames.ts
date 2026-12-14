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
