export function generateTextFragmentUrl(baseUrl: string, selectedText: string): string {
  const paragraphs = selectedText
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  let textToUse = '';
  for (const paragraph of paragraphs) {
    const cleaned = paragraph.replace(/\s+/g, ' ').trim();
    if (cleaned.length >= 20) {
      textToUse = cleaned;
      break;
    }
  }

  if (!textToUse) {
    textToUse = selectedText.replace(/\s+/g, ' ').trim();
  }

  if (textToUse.length > 300) {
    textToUse = textToUse.slice(0, 300).replace(/[\uD800-\uDBFF]$/u, '');
  }

  const encoded = encodeURIComponent(textToUse);
  const hash = baseUrl.indexOf('#');
  const directive = hash < 0 ? -1 : baseUrl.indexOf(':~:', hash);
  const url = directive < 0 ? baseUrl : baseUrl.slice(0, directive);
  return url + (hash < 0 ? '#' : '') + ':~:text=' + encoded;
}
