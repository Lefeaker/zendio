import { replaceFrameSlots } from './notebookFrames';
import { noteBlocks } from './readerAnnotations';
// Project edits only for generated, addressable annotations. Keep prose separate.
const definition = /^\[\^(\d+)\]: (.*(?:\n {4}.*)*)/gmu;
const timestamp =
  /^(\d+\. \[\d+:[\d:]+\]\(.+?\))(?: (.*))?\n\t!\[Screenshot\]\(zendio-frame:([^\n)]+)\)$/gmu;

export function projectComments(
  text: string,
  base: string,
  ids: string[],
  update: (id: string, value: string) => void,
  video = false
) {
  let result = base;
  if (ids.length && text.includes('[^')) {
    const numbers = new Set(ids.map((_, i) => String(i + 1)));
    const edited = noteBlocks(text.split('\n'), numbers);
    result = base.replace(definition, (line: string, n: string, comment: string) => {
      const value = edited.get(n)?.text.slice(n.length + 5);
      const id = ids[Number(n) - 1];
      if (!id || value === undefined || comment === value) return line;
      update(id, value.replace(/\n {4}/gu, '\n'));
      return '[^' + n + ']: ' + value;
    });
  }
  if (!video) return result;
  const comments = new Map<string, { prefix: string; value: string }>();
  const active = new Set<number>();
  replaceFrameSlots(text, (_token, indent, index) => {
    if (indent) active.add(index);
    return undefined;
  });
  for (const match of text.matchAll(timestamp)) {
    if (!active.has(match.index + match[0].indexOf('\n'))) continue;
    if (match[3] && match[1]) comments.set(match[3], { prefix: match[1], value: match[2] ?? '' });
  }
  return result.replace(
    timestamp,
    (line: string, prefix: string, comment: string | undefined, slot: string) => {
      const edited = comments.get(slot);
      if (!edited || edited.prefix !== prefix || edited.value === (comment ?? '')) return line;
      let id: string;
      try {
        id = decodeURIComponent(slot);
      } catch {
        return line;
      }
      update(id, edited.value);
      return (
        prefix +
        (edited.value ? ' ' + edited.value : '') +
        '\n\t![Screenshot](zendio-frame:' +
        slot +
        ')'
      );
    }
  );
}
