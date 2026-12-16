export type TextSegment = { node: Text; start: number; end: number };

export function collectTextSegments(doc: Document): { fullText: string; segments: TextSegment[] } {
  const root = doc.body ?? doc.documentElement;
  if (!root) {
    return { fullText: '', segments: [] };
  }

  const segments: TextSegment[] = [];
  let fullText = '';
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!(node instanceof Text) || node.data.length === 0) {
        return NodeFilter.FILTER_REJECT;
      }
      const parent = node.parentElement;
      if (!parent) {
        return NodeFilter.FILTER_REJECT;
      }
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  let current = walker.nextNode();
  while (current) {
    const node = current as Text;
    const start = fullText.length;
    fullText += node.data;
    segments.push({ node, start, end: fullText.length });
    current = walker.nextNode();
  }

  return { fullText, segments };
}

export function createRangeFromOffsets(
  doc: Document,
  segments: TextSegment[],
  start: number,
  end: number
): Range | null {
  const startPosition = locateTextPosition(segments, start, true);
  const endPosition = locateTextPosition(segments, end);
  if (!startPosition || !endPosition) {
    return null;
  }

  const range = doc.createRange();
  range.setStart(startPosition.node, startPosition.offset);
  range.setEnd(endPosition.node, endPosition.offset);
  return range;
}

export function locateTextPosition(
  segments: TextSegment[],
  absoluteOffset: number,
  preferNext = false
): { node: Text; offset: number } | null {
  if (segments.length === 0) {
    return null;
  }

  let low = 0;
  let high = segments.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const end = segments[mid].end;
    if (end < absoluteOffset || (preferNext && end === absoluteOffset)) low = mid + 1;
    else high = mid;
  }
  const segment = segments[low];
  return segment ? { node: segment.node, offset: absoluteOffset - segment.start } : null;
}
