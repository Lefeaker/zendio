import type { ReaderHighlightRecord } from './services/highlightManager';

export function createDetachedReaderHighlight(
  doc: Document,
  id: string,
  selectedHtml: string,
  selectedText: string,
  comment: string,
  fragmentUrl: string,
  createdAt = Date.now()
): ReaderHighlightRecord {
  const wrapper = doc.createElement('mark');
  wrapper.className = 'aiob-reader-highlight';
  wrapper.dataset.readerHighlightId = id;
  const trimmedComment = comment.trim();
  if (trimmedComment) {
    wrapper.dataset.readerComment = trimmedComment;
  }
  wrapper.textContent = selectedText;

  return {
    id,
    selectedHtml,
    selectedText,
    comment: trimmedComment,
    fragmentUrl,
    wrapper,
    wrapperSegments: [wrapper],
    createdAt
  };
}

export function snapshotSelection(doc: Document): Range[] {
  const selection = doc.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return [];
  }
  return Array.from({ length: selection.rangeCount }, (_value, index) =>
    selection.getRangeAt(index).cloneRange()
  );
}

export function restoreSelection(doc: Document, ranges: Range[]): void {
  const selection = doc.defaultView?.getSelection();
  if (!selection) {
    return;
  }
  selection.removeAllRanges();
  for (const range of ranges) {
    selection.addRange(range);
  }
}

type HighlightWrapperSnapshot = {
  wrapper: HTMLElement;
  parent: ParentNode | null;
  nextSibling: ChildNode | null;
  childNodes: ChildNode[];
};
export function snapshotHighlightWrappers(
  highlight: ReaderHighlightRecord
): HighlightWrapperSnapshot[] {
  return highlight.wrapperSegments.map((wrapper) => ({
    wrapper,
    parent: wrapper.parentNode,
    nextSibling: wrapper.nextSibling,
    childNodes: Array.from(wrapper.childNodes)
  }));
}

export function restoreHighlightWrappers(snapshots: HighlightWrapperSnapshot[]): void {
  for (const snapshot of snapshots) {
    const { wrapper, parent, nextSibling, childNodes } = snapshot;
    if (!parent || wrapper.isConnected) {
      continue;
    }
    parent.insertBefore(
      wrapper,
      nextSibling && nextSibling.parentNode === parent ? nextSibling : null
    );
    for (const child of childNodes) {
      if (child.parentNode === parent) {
        wrapper.appendChild(child);
      }
    }
  }
}

export function sameReaderLocation(initial: string, doc: Document) {
  const current = doc.location?.href;
  if (current === initial) return true;
  if (!initial || !current || current.split('#')[0] !== initial.split('#')[0]) return false;
  // A normal table-of-contents jump does not change the source article.
  const anchor = (url: string) => {
    const hash = url.split('#')[1]?.split(':~:')[0] ?? '';
    if (!hash) return true;
    try {
      return !!doc.getElementById(decodeURIComponent(hash));
    } catch {
      return false;
    }
  };
  return anchor(initial) && anchor(current);
}
