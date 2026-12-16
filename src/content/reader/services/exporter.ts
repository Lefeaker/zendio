import { unwrapNode } from '../utils/readerMarkdownInlineDom';
import type {
  ReaderHighlightInput,
  ReaderMarkdownPayload,
  ReaderMarkdownParams,
  ReaderFullMarkdownParams
} from '../utils/markdownBuilder';
import { ReaderHighlightManager, type ReaderHighlightRecord } from './highlightManager';
import { createExactTextRangeResolver } from '../sessionDraftTextResolver';

export interface ReaderMarkdownBuilders {
  buildHighlightsMarkdown: (input: ReaderMarkdownParams) => ReaderMarkdownPayload;
  buildFullMarkdown: (input: ReaderFullMarkdownParams) => ReaderMarkdownPayload;
}

export interface ReaderExporterDependencies extends Partial<ReaderMarkdownBuilders> {
  loadMarkdownBuilders?: () => Promise<ReaderMarkdownBuilders>;
}

export type ReaderExportMode = 'highlights' | 'full';

export interface BuildMarkdownOptions extends ReaderMarkdownParams {
  mode: ReaderExportMode;
  documentClone?: Document;
}

export class ReaderSessionExporter {
  private markdownBuildersPromise: Promise<ReaderMarkdownBuilders> | null = null;

  constructor(private readonly deps: ReaderExporterDependencies) {}

  prepareHighlights(
    highlights: ReaderHighlightRecord[],
    manager: ReaderHighlightManager
  ): ReaderHighlightInput[] {
    let footnoteCursor = 1;

    return highlights.map((highlight) => {
      const trimmedComment = highlight.comment.trim();
      let footnoteIndex: number | undefined;
      if (trimmedComment) {
        footnoteIndex = footnoteCursor++;
      }

      manager.assignFootnote(highlight, trimmedComment, footnoteIndex);

      const reconstructedText = manager.reconstructText(highlight);
      const payload: ReaderHighlightInput = {
        id: highlight.id,
        ...(highlight.anchor ? { anchor: highlight.anchor } : {}),
        selectedHtml: highlight.selectedHtml,
        selectedText: reconstructedText,
        comment: trimmedComment,
        fragmentUrl: highlight.fragmentUrl
      };

      if (footnoteIndex !== undefined) {
        payload.footnoteIndex = footnoteIndex;
      }

      return payload;
    });
  }

  applyTokens(clone: Document, highlights: ReaderHighlightInput[]): void {
    // Frameworks can rebuild an article without its injected marks. Recover on
    // the detached clone only, resolving every range before inserting tokens.
    const present = new Set(
      Array.from(clone.querySelectorAll('mark.aiob-reader-highlight'), (el) =>
        el.getAttribute('data-reader-highlight-id')
      )
    );
    const missing = highlights.filter((h) => h.id && h.anchor && !present.has(h.id));
    if (missing.length) {
      const resolve = createExactTextRangeResolver(clone);
      const manager = new ReaderHighlightManager(clone);
      const ranges = missing.map((h) => resolve(h.selectedText, h.anchor));
      missing.forEach((h, i) => {
        const range = ranges[i];
        if (
          range &&
          h.id &&
          !range.startContainer.parentElement?.closest('mark.aiob-reader-highlight')
        )
          manager.createHighlight({ ...h, id: h.id, range });
      });
    }
    this.normalizeCloneHighlightSegments(clone, highlights);
    this.applyFootnotesToClone(clone, highlights);
  }

  async buildMarkdown(options: BuildMarkdownOptions): Promise<ReaderMarkdownPayload> {
    const builders = await this.getMarkdownBuilders();

    const { mode, documentClone, ...params } = options;
    if (mode === 'full') {
      if (!documentClone) {
        throw new Error('[ReaderSessionExporter] documentClone is required for full export mode.');
      }
      return builders.buildFullMarkdown({ ...params, documentClone });
    }
    return builders.buildHighlightsMarkdown(params);
  }

  private getMarkdownBuilders(): Promise<ReaderMarkdownBuilders> {
    if (this.markdownBuildersPromise !== null) {
      return this.markdownBuildersPromise;
    }

    if (this.deps.loadMarkdownBuilders) {
      this.markdownBuildersPromise = this.deps.loadMarkdownBuilders();
      return this.markdownBuildersPromise;
    }

    const { buildHighlightsMarkdown, buildFullMarkdown } = this.deps;
    if (!buildHighlightsMarkdown || !buildFullMarkdown) {
      throw new Error('[ReaderSessionExporter] Markdown builders are not configured.');
    }

    this.markdownBuildersPromise = Promise.resolve({
      buildHighlightsMarkdown,
      buildFullMarkdown
    });
    return this.markdownBuildersPromise;
  }

  private normalizeCloneHighlightSegments(
    clone: Document,
    highlights: ReaderHighlightInput[]
  ): void {
    const processed = new Set<string>();
    for (const highlight of highlights) {
      const id = highlight.id;
      if (!id || processed.has(id)) {
        continue;
      }
      processed.add(id);

      const segments = Array.from(
        clone.querySelectorAll<HTMLElement>(
          `mark.aiob-reader-highlight[data-reader-highlight-id="${id}"]`
        )
      );
      if (!segments.length) {
        continue;
      }

      segments.sort((a, b) => {
        if (a === b) {
          return 0;
        }
        const position = a.compareDocumentPosition(b);
        if (position & Node.DOCUMENT_POSITION_FOLLOWING) {
          return -1;
        }
        if (position & Node.DOCUMENT_POSITION_PRECEDING) {
          return 1;
        }
        return 0;
      });

      const firstSegment = segments[0];
      const lastSegment = segments[segments.length - 1];

      const startToken = clone.createTextNode(`[[AIIOB_HL:${id}:S]]`);
      const startRange = clone.createRange();
      startRange.setStartBefore(firstSegment);
      startRange.collapse(true);
      startRange.insertNode(startToken);
      startRange.detach?.();

      const endTokenValue =
        highlight.footnoteIndex !== undefined
          ? `[[AIIOB_HL:${id}:E:${highlight.footnoteIndex}]]`
          : `[[AIIOB_HL:${id}:E]]`;
      const endToken = clone.createTextNode(endTokenValue);
      const endRange = clone.createRange();
      endRange.setStartAfter(lastSegment);
      endRange.collapse(true);
      endRange.insertNode(endToken);
      endRange.detach?.();

      segments.forEach((segment, index) => {
        segment.dataset.segmentIndex = String(index);
        const role =
          segments.length === 1
            ? 'single'
            : index === 0
              ? 'start'
              : index === segments.length - 1
                ? 'end'
                : 'middle';
        segment.dataset.readerSegmentRole = role;
        if (highlight.footnoteIndex !== undefined && (role === 'end' || role === 'single')) {
          segment.dataset.readerFootnote = String(highlight.footnoteIndex);
        } else {
          delete segment.dataset.readerFootnote;
        }
        unwrapNode(segment);
      });

      this.stripInlineFormattingBetweenTokens(startToken, endToken);
    }
  }

  private applyFootnotesToClone(clone: Document, highlights: ReaderHighlightInput[]): void {
    for (const highlight of highlights) {
      if (!highlight.id) {
        continue;
      }
      const nodes = clone.querySelectorAll<HTMLElement>(
        `[data-reader-highlight-id="${highlight.id}"]`
      );
      nodes.forEach((node) => {
        const role = node.dataset.readerSegmentRole ?? 'single';
        if (highlight.footnoteIndex && (role === 'end' || role === 'single')) {
          node.setAttribute('data-reader-footnote', String(highlight.footnoteIndex));
        } else {
          node.removeAttribute('data-reader-footnote');
        }
        if (highlight.comment) {
          node.setAttribute('data-reader-comment', highlight.comment);
        } else {
          node.removeAttribute('data-reader-comment');
        }
      });
    }
  }

  private stripInlineFormattingBetweenTokens(startToken: Node, endToken: Node): void {
    const inlineTags = new Set([
      'B',
      'STRONG',
      'I',
      'EM',
      'U',
      'SPAN',
      'MARK',
      'SMALL',
      'SUB',
      'SUP'
    ]);
    let current: Node | null = startToken.nextSibling;
    while (current && current !== endToken) {
      const next = current.nextSibling;
      if (current.nodeType === Node.ELEMENT_NODE && inlineTags.has((current as Element).tagName)) {
        unwrapNode(current as HTMLElement);
      }
      current = next;
    }
  }
}
