/// <reference lib="es2022.intl" />
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const words = new Intl.Segmenter(undefined, { granularity: 'word' });

export function deletionBoundary(
  source: string,
  at: number,
  backward: boolean,
  unit: 'word' | 'line' | 'character'
) {
  const next = backward ? at - 1 : at;
  const character = graphemes.segment(source).containing(next);
  if (!character) return at;
  const single = backward ? character.index : character.index + character.segment.length;
  if (unit === 'character' || character.segment === '\n') return single;
  const lineStart = source.lastIndexOf('\n', at - 1) + 1;
  const newline = source.indexOf('\n', at);
  const lineEnd = newline < 0 ? source.length : newline;
  if (unit === 'line') return backward ? lineStart : lineEnd;
  const segments = words.segment(source);
  let cursor = at;
  while (backward ? cursor > lineStart : cursor < lineEnd) {
    const part = segments.containing(backward ? cursor - 1 : cursor);
    if (!part) break;
    cursor = backward ? part.index : part.index + part.segment.length;
    if (part.isWordLike) break;
  }
  return Math.max(lineStart, Math.min(lineEnd, cursor));
}
