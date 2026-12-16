import { blockContext, indexRecords } from './sessionDraftBlockContext';
import { sha256Hex } from '@shared/sessionDrafts/pageIdentity';
type TextSegment = { node: Text; start: number; end: number };

export type TextAnchor = NonNullable<
  import('@shared/sessionDrafts').ReaderSessionDraftHighlightPayload['anchor']
>;
type Section = { start: number; end: number; key: string };

// Index headings once per document snapshot. A repeated title alone cannot
// disambiguate its sections, so never use it as a fallback.
function indexSections(segments: TextSegment[], length: number) {
  const sections: Section[] = [];
  let last: Element | null = null;
  for (const { node, start } of segments) {
    const heading = node.parentElement?.closest('h1,h2,h3,h4,h5,h6');
    if (!heading || heading === last) continue;
    last = heading;
    const previous = sections.at(-1);
    if (previous) previous.end = start;
    sections.push({ start, end: length, key: sha256Hex(heading.textContent?.trim() ?? '') });
  }
  return sections;
}

function uniqueInSection(body: string, text: string, section: Pick<Section, 'start' | 'end'>) {
  const first = body.indexOf(text, section.start);
  if (first < 0 || first + text.length > section.end) return null;
  const second = body.indexOf(text, first + 1);
  return second < 0 || second + text.length > section.end ? first : null;
}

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
  const sections = indexSections(segments, fullText.length);
  const section = sections.find((s) => offset >= s.start && offset < s.end);
  const records = indexRecords(segments, fullText);
  const owner = records.at(first.node);
  if (owner) {
    const stable =
      owner.label &&
      owner.labelEnd <= offset &&
      records.lookup(owner.key) === owner &&
      uniqueInSection(fullText, text, owner) === offset;
    return {
      offset,
      digest: contextDigest(fullText, offset, text.length),
      ...(section ? { section: section.key } : {}),
      block: stable ? owner.key : records.snapshot()
    };
  }
  const unique =
    section &&
    !sections.some((s) => s !== section && s.key === section.key) &&
    uniqueInSection(fullText, text, section) === offset;
  return {
    ...(unique
      ? { section: section.key, block: blockContext(segments, fullText, offset, section) }
      : {}),
    offset,
    digest: contextDigest(fullText, offset, text.length)
  };
}

export function createExactTextRangeResolver(
  doc: Document,
  spans?: Map<Range, { start: number; end: number }>
): (selectedText: string, anchor?: TextAnchor) => Range | null {
  const { fullText, segments } = collectTextSegments(doc);
  let sections: Section[] | undefined;
  let records: ReturnType<typeof indexRecords> | undefined;
  const recordIndex = () => (records ??= indexRecords(segments, fullText));
  const claimedSpans: Array<{ start: number; end: number }> = [];

  return (selectedText: string, anchor?: TextAnchor): Range | null => {
    if (!selectedText) {
      return null;
    }

    let searchIndex = 0;
    if (anchor?.block?.startsWith('r1:')) {
      const owner = recordIndex().lookup(anchor.block);
      if (!owner?.label) return null;
      const position = uniqueInSection(fullText, selectedText, owner);
      if (position === null || position < owner.labelEnd) return null;
      const node = locateTextPosition(segments, position, true)?.node;
      if (!node || recordIndex().at(node) !== owner) return null;
      if (anchor.section) {
        sections ??= indexSections(segments, fullText.length);
        if (
          !sections.some((s) => s.key === anchor.section && s.start <= position && position < s.end)
        )
          return null;
      }
      searchIndex = position;
    } else if (anchor?.block?.startsWith('s1:')) {
      if (
        recordIndex().snapshot() !== anchor.block ||
        !fullText.startsWith(selectedText, anchor.offset) ||
        contextDigest(fullText, anchor.offset, selectedText.length) !== anchor.digest
      )
        return null;
      searchIndex = anchor.offset;
    } else if (anchor?.section) {
      sections ??= indexSections(segments, fullText.length);
      const matching = sections.filter((section) => section.key === anchor.section);
      if (matching.length !== 1) return null;
      const position = uniqueInSection(fullText, selectedText, matching[0]);
      if (position === null) return null;
      const verified = anchor.block
        ? blockContext(segments, fullText, position, matching[0], anchor.block) === anchor.block
        : contextDigest(fullText, position, selectedText.length) === anchor.digest;
      if (!verified) return null;
      searchIndex = position;
    } else if (anchor) {
      const matches = (at: number) =>
        contextDigest(fullText, at, selectedText.length) === anchor.digest;
      if (fullText.startsWith(selectedText, anchor.offset) && matches(anchor.offset)) {
        searchIndex = anchor.offset;
      } else {
        // Legacy anchors have only context. Even a single surviving occurrence
        // can belong to a different passage after a page edit.
        let found: number | undefined;
        for (
          let at = fullText.indexOf(selectedText);
          at >= 0;
          at = fullText.indexOf(selectedText, at + 1)
        ) {
          if (!matches(at)) continue;
          if (found !== undefined) return null;
          found = at;
        }
        if (found === undefined) return null;
        searchIndex = found;
      }
    }
    if (anchor && !anchor.block?.includes(':')) {
      const node = locateTextPosition(segments, searchIndex, true)?.node;
      const owner = node && recordIndex().at(node);
      if (owner?.label && owner.labelEnd <= searchIndex) {
        // The old tail might describe every station. Accept a digest only
        // if it actually covers this unique leading field.
        if (recordIndex().lookup(owner.key) !== owner) return null;
        if (!anchor.block && searchIndex - owner.start > 48) return null;
        if (anchor.block && searchIndex - owner.start > 80) {
          const fieldEnd = owner.labelEnd;
          const within = fullText.slice(Math.max(fieldEnd, searchIndex - 80), searchIndex).trim();
          if (sha256Hex(JSON.stringify(['record', owner.label, within])) !== anchor.block)
            return null;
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

      if (!anchor && claimedSpans.some((span) => start < span.end && end > span.start)) {
        continue;
      }

      const range = createRangeFromOffsets(doc, segments, start, end);
      if (!range) {
        if (anchor) return null;
        continue;
      }
      if (range.toString() !== selectedText) {
        range.detach?.();
        if (anchor) return null;
        continue;
      }

      claimedSpans.push({ start, end });
      spans?.set(range, { start, end });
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

// Resolve against a single snapshot. Neither anchored claimant wins an
// overlap by array order. Legacy unanchored rows still consume occurrences.
export function resolveHighlightRanges(
  doc: Document,
  items: { selectedText: string; anchor?: TextAnchor | undefined }[]
) {
  const spans = new Map<Range, { start: number; end: number }>();
  const resolve = createExactTextRangeResolver(doc, spans);
  const ranges = items.map((h) => resolve(h.selectedText, h.anchor));
  const conflicts = new Set<Range>();
  let previous: [Range, { start: number; end: number }] | undefined;
  for (const current of [...spans].sort((a, b) => a[1].start - b[1].start)) {
    if (previous && previous[1].end > current[1].start) {
      conflicts.add(previous[0]);
      conflicts.add(current[0]);
    }
    if (!previous || previous[1].end <= current[1].end) previous = current;
  }
  return ranges.map((range) => (range && !conflicts.has(range) ? range : null));
}
