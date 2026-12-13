// Intercept native deletion before the browser mutates the text (including virtual keyboards).
export function selectTimestampForDeletion(
  editor: HTMLTextAreaElement,
  direction: string
): boolean {
  const start = editor.selectionStart,
    end = editor.selectionEnd;
  const position = direction.endsWith('Backward') ? start - 1 : end;
  const links = /\[(?:\d+:)?\d{1,}:\d{2}\]\(https?:\/\/(?:[^()\s]|\([^()\s]*\))+\)/gu;
  let from = start,
    to = end;
  for (const match of editor.value.matchAll(links)) {
    const left = match.index,
      right = left + match[0].length;
    if (editor.value[left - 1] === '!') continue;
    const touches =
      start === end ? left <= position && position < right : left < end && right > start;
    if (touches) {
      from = Math.min(from, left);
      to = Math.max(to, right);
    }
  }
  if (from === start && to === end) return false;
  editor.setSelectionRange(from, to);
  return true;
}
