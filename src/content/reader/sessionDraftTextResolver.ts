import { sha256Hex } from '@shared/sessionDrafts/pageIdentity';
type TextSegment = { node: Text; start: number; end: number };

export type TextAnchor = { offset: number; digest: string };
// Do not persist the unselected text surrounding an excerpt.
function contextDigest(body: string, start: number, length: number) {
  return sha256Hex(
    JSON.stringify([
      body.slice(Math.max(0, start - 48), start),
      body.slice(start + length, start + length + 48)
    ])
  );
}

export function selectionAnchor(wrapper: HTMLElement, text: string): TextAnchor | undefined {
  if (!wrapper?.isConnected || !text) return;
  const { segments, fullText } = collectTextSegments(wrapper.ownerDocument);
  const first = segments.find(({ node }) => wrapper.contains(node));
  if (!first) return;
  const offset = fullText.indexOf(text, first.start);
  if (offset < 0 || offset >= first.start + (wrapper.textContent?.length ?? 0)) return;
  return {
    offset,
    digest: contextDigest(fullText, offset, text.length)
  };
}

export function createExactTextRangeResolver(
  doc: Document
): (selectedText: string, anchor?: TextAnchor) => Range | null {
  const { fullText, segments } = collectTextSegments(doc);
  const claimedSpans: Array<{ start: number; end: number }> = [];

  return (selectedText: string, anchor?: TextAnchor): Range | null => {
    if (!selectedText) {
      return null;
    }

    let searchIndex = 0;
    if (anchor) {
      const original = anchor.offset;
      if (
        fullText.startsWith(selectedText, original) &&
        contextDigest(fullText, original, selectedText.length) === anchor.digest
      )
        searchIndex = original;
      else {
        const first = fullText.indexOf(selectedText);
        if (first < 0) return null;
        const second = fullText.indexOf(selectedText, first + 1);
        if (second >= 0) {
          let found = -1;
          for (let at = first; at >= 0; at = fullText.indexOf(selectedText, at + 1)) {
            if (contextDigest(fullText, at, selectedText.length) !== anchor.digest) continue;
            if (found !== -1) return null;
            found = at;
          }
          if (found === -1) return null;
          searchIndex = found;
        }
      }
    }
    while (searchIndex <= fullText.length) {
      const start = fullText.indexOf(selectedText, searchIndex);
      if (start === -1) {
        return null;
      }
      const end = start + selectedText.length;
      searchIndex = start + Math.max(selectedText.length, 1);

      if (claimedSpans.some((span) => start < span.end && end > span.start)) {
        if (anchor) return null;
        continue;
      }

      const range = createRangeFromOffsets(doc, segments, start, end);
      if (!range) {
        continue;
      }
      if (range.toString() !== selectedText) {
        range.detach?.();
        continue;
      }

      claimedSpans.push({ start, end });
      return range;
    }

    return null;
  };
}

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

  for (const segment of segments) {
    if (absoluteOffset < segment.end) {
      return {
        node: segment.node,
        offset: absoluteOffset - segment.start
      };
    }
    if (!preferNext && absoluteOffset === segment.end) {
      return {
        node: segment.node,
        offset: segment.node.data.length
      };
    }
  }

  return null;
}
