import { Readability } from '@mozilla/readability';
import { preprocessDocument } from '@third-party/obsidian-clipper/domPrep';
import { createClipperTurndown } from '../../clipper/shared/turndownFactory';
import {
  highlightMarkdownBlock,
  normalizeListBullets,
  cleanBulletArtifacts,
  ensureLeadingBullet,
  appendFootnoteRef,
  appendLocatorLink,
  buildFootnote,
  ensureListWrapped
} from '../../clipper/utils/markdown';
import {
  generateClipperTitle,
  formatDateTime,
  createClipperExportIdentity,
  type ClipperExportIdentity
} from '../../clipper/utils/datetime';
import type { ClipPayload } from '@shared/types/clip';
import { generateYamlFrontMatter } from '@shared/utils/yamlGenerator';
import {
  findBlockContainer,
  inferReaderSegmentRole,
  liftToAncestorChild,
  normalizeHighlightSegments,
  resolveCommonAncestor,
  replaceDocumentBodyWithParsedHtml,
  shouldUnwrapInlineElement,
  stripInlineFormattingBetweenTokens,
  unwrapNode
} from './readerMarkdownDom';

export interface ReaderHighlightInput {
  anchor?: import('../sessionDraftTextResolver').TextAnchor | undefined;
  id?: string;
  selectedHtml: string;
  selectedText: string;
  comment: string;
  fragmentUrl: string;
  footnoteIndex?: number;
}

export interface ReaderMarkdownParams {
  onInlineMark?: (id: string, offset: number) => void;
  exportIdentity?: ClipperExportIdentity;
  /** Keep the previewed filename stable without backdating the export or its YAML. */
  titleTimestamp?: number;
  pageTitle: string;
  pageUrl: string;
  highlights: ReaderHighlightInput[];
}

export interface ReaderFullMarkdownParams extends ReaderMarkdownParams {
  documentClone: Document;
}
export interface ReaderMarkdownPayload extends ClipPayload {}

interface HighlightSectionResult {
  body: string;
  footnotes: string[];
}

export function readerClipBody(params: ReaderMarkdownParams) {
  const { pageUrl, highlights } = params;
  const { body, footnotes } = buildHighlightSection(pageUrl, highlights, {
    includeFragmentLinks: true
  });
  return [body, ...footnotes].join('\n\n');
}

export function buildReaderHighlightsMarkdown(params: ReaderMarkdownParams): ReaderMarkdownPayload {
  return buildReaderDocument(params, 'highlights', readerClipBody(params));
}

export function buildReaderDocument(
  params: ReaderMarkdownParams,
  mode: 'highlights' | 'full',
  body: string
): ReaderMarkdownPayload {
  const { pageTitle, pageUrl, highlights } = params;
  const identity = params.exportIdentity ?? createClipperExportIdentity();
  const now = new Date(identity.exportStartedAt);
  const clippedAt = formatDateTime(now);
  const clipTitle = generateClipperTitle(
    pageTitle,
    new Date(params.titleTimestamp ?? identity.exportStartedAt),
    identity.operationId
  );

  const domain = deriveDomain(pageUrl);
  const normalizedDomain = domain === 'unknown' ? undefined : domain;
  const frontMatter = generateYamlFrontMatter(
    'clipper',
    {
      type: 'clipper',
      title: pageTitle,
      url: pageUrl,
      clipped_at: clippedAt,
      highlight_count: highlights.length,
      export_mode: mode,
      tags: ['clipping', 'reading'],
      ...(normalizedDomain !== undefined && { domain: normalizedDomain })
    },
    {
      ...(normalizedDomain !== undefined && { domain: normalizedDomain })
    }
  );

  const markdown = `${frontMatter}\n\n${body}`;

  const commentCount = highlights.filter((highlight) => highlight.comment).length;

  return {
    type: 'clipper',
    title: clipTitle,
    markdown,
    meta: {
      ...identity,
      url: pageUrl,
      domain,
      highlightCount: highlights.length,
      commentCount,
      fragmentUrls: highlights.map((highlight) => highlight.fragmentUrl),
      clippedAtISO: clippedAt,
      readerMode: true,
      exportMode: mode
    }
  };
}

export function buildReaderFullMarkdown(params: ReaderFullMarkdownParams): ReaderMarkdownPayload {
  const { pageUrl, highlights, documentClone } = params;
  const { footnotes } = buildHighlightSection(pageUrl, highlights);
  documentClone.getElementById('aiob-reader-panel')?.remove();
  documentClone.getElementById('obsidian-clipper-dialog')?.remove();

  const prepared = preprocessDocument(documentClone, pageUrl);
  const readable = new Readability(prepared).parse();
  const articleHost = documentClone.implementation.createHTMLDocument('');
  replaceDocumentBodyWithParsedHtml(articleHost, readable?.content || documentClone.body.innerHTML);
  normalizeHighlightSegments(articleHost, highlights);
  const articleHtml = articleHost.body.innerHTML;

  const turndown = createClipperTurndown(pageUrl);
  turndown.addRule('readerHighlightMark', {
    filter: (node: HTMLElement) =>
      node.nodeName === 'MARK' && node.classList.contains('aiob-reader-highlight'),
    replacement: (content: string, node: Node) => {
      const element = node as HTMLElement;
      const role = inferReaderSegmentRole(element);
      const index = element.dataset.readerFootnote;
      const inner = content.trim();
      if (!inner) {
        return content;
      }
      const leading = content.match(/^\s*/)?.[0] ?? '';
      const trailing = content.match(/\s*$/)?.[0] ?? '';
      let highlighted: string;
      switch (role) {
        case 'start':
          highlighted = `==${inner}`;
          break;
        case 'middle':
          highlighted = inner;
          break;
        case 'end':
          highlighted = `${inner}==`;
          if (index) {
            highlighted += `[^${index}]`;
          }
          break;
        default:
          highlighted = `==${inner}==`;
          if (index) {
            highlighted += `[^${index}]`;
          }
          break;
      }
      return `${leading}${highlighted}${trailing}`;
    }
  });

  let articleMarkdown = turndown.turndown(articleHtml).trim();
  const rendered = new Set<string>();
  articleMarkdown = applyHighlightTokens(articleMarkdown, rendered, params.onInlineMark);
  // An article extractor may omit entire blocks. Keep their original excerpts
  // and references separate, without creating a locator to a different quote.
  const detached = highlights.filter((h) => h.id && !rendered.has(h.id));
  if (detached.length) {
    const { body } = buildHighlightSection(pageUrl, detached);
    articleMarkdown += '\n\n> ' + body.replaceAll('\n', '\n> ');
  }
  return buildReaderDocument(params, 'full', [articleMarkdown, ...footnotes].join('\n\n'));
}

function buildHighlightSection(
  pageUrl: string,
  highlights: ReaderHighlightInput[],
  options: { includeFragmentLinks?: boolean } = {}
): HighlightSectionResult {
  const highlightBlocks: string[] = [];
  const footnotes: string[] = [];
  const { includeFragmentLinks = false } = options;
  const turndown = createClipperTurndown(pageUrl);

  for (const highlight of highlights) {
    const normalizedText = highlight.selectedText.replace(/\s+/g, ' ').trim();
    let highlighted: string;

    if (normalizedText) {
      highlighted = `- ==${normalizedText}==`;
    } else {
      const markdown = turndown.turndown(ensureListWrapped(highlight.selectedHtml));
      highlighted = highlightMarkdownBlock(markdown);
      highlighted = ensureLeadingBullet(cleanBulletArtifacts(normalizeListBullets(highlighted)));
    }

    if (highlight.comment && highlight.footnoteIndex) {
      const footnote = buildFootnote(highlight.comment, highlight.footnoteIndex);
      highlighted = appendFootnoteRef(highlighted, footnote.ref);
      if (footnote.definition) {
        footnotes.push(footnote.definition);
      }
    }

    if (includeFragmentLinks && highlight.fragmentUrl) {
      highlighted = appendLocatorLink(highlighted, highlight.fragmentUrl);
    }

    highlighted = applyHighlightTokens(highlighted);
    highlightBlocks.push(highlighted);
  }

  return {
    body: highlightBlocks.join('\n\n'),
    footnotes
  };
}

function deriveDomain(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'unknown';
  }
}

function applyHighlightTokens(
  markdown: string,
  rendered?: Set<string>,
  onMark?: ReaderMarkdownParams['onInlineMark']
): string {
  const unescaped = markdown.replace(/\\\[/g, '[').replace(/\\\]/g, ']').replace(/\\_/g, '_');

  if (rendered) {
    const opened = new Set<string>();
    for (const [, id, side] of unescaped.matchAll(/\[\[AIIOB_HL:([^\]:]+):([SE])(?::\d+)?\]\]/gu)) {
      if (!id) continue;
      if (side === 'S') opened.add(id);
      else if (opened.has(id)) rendered.add(id.replace(/__\d+$/u, ''));
    }
  }
  // Resolve offsets in the final body, after stripping the token markup.
  let delta = 0;
  return unescaped.replace(
    /\[\[AIIOB_HL:([^\]:]+):S\]\]\s*|\s*\[\[AIIOB_HL:[^\]:]+:E(?::(\d+))?\]\]/gu,
    (token: string, id: string | undefined, footnote: string | undefined, offset: number) => {
      if (id) onMark?.(id.replace(/__\d+$/u, ''), offset + delta);
      const value = footnote ? '==[^' + footnote + ']' : '==';
      delta += value.length - token.length;
      return value;
    }
  );
}

export const __readerMarkdownBuilderTestUtils = {
  deriveDomain,
  normalizeHighlightSegments,
  resolveCommonAncestor,
  findBlockContainer,
  liftToAncestorChild,
  unwrapNode,
  applyHighlightTokens,
  stripInlineFormattingBetweenTokens,
  shouldUnwrapInlineElement,
  inferReaderSegmentRole
};
