import type { ReaderSessionOperationContext } from './sessionOperationContext';
import {
  buildReaderDocument,
  readerClipBody,
  type ReaderMarkdownParams,
  type ReaderMarkdownPayload
} from './utils/markdownBuilder';
import { collectNotebookImages } from '../shared/panels/notebookImages';
import { splitMarkdown, notebookBody, type NotebookDraft } from '../shared/panels/notebookDocument';

// Upgrade pre-editor baselines once, before the session accepts new selections.
// The restored clippings are the starting set, never fresh content from the page.
export function restoreReaderBaseline(note: NotebookDraft, params: ReaderMarkdownParams) {
  if (note.notebookBase === undefined || (note.notebookMeta?.reader && !note.notebookMeta.detached))
    return;
  let index = 0;
  const highlights = params.highlights.map((h) => ({
    ...h,
    ...(h.comment.trim() ? { footnoteIndex: ++index } : {})
  }));
  note.notebookBase = readerClipBody({ ...params, highlights });
  note.notebookFootnotes = highlights.filter((h) => h.footnoteIndex).map((h) => h.id ?? '');
  note.notebookMeta = { ...note.notebookMeta, reader: true };
  delete note.notebookMeta.detached;
}

export async function readerNotebookSource(ctx: ReaderSessionOperationContext) {
  if (ctx.isOriginalDocument?.() === false) {
    ctx.panelCoordinator.showOriginalPage(ctx.url);
    throw new Error('READER_SOURCE_CHANGED');
  }
  const { exporter } = ctx.dependencies;
  const drafts = ctx.panelCoordinator.snapshotCommentDrafts();
  const mode = ctx.state.notebookMeta?.reader ? 'highlights' : ctx.state.readingConfig.exportMode;
  const documentClone = mode === 'full' ? (ctx.doc.cloneNode(true) as Document) : undefined;
  let footnote = 0;
  const highlights = ctx.state.highlights.map((record) => {
    const comment = (drafts[record.id] ?? record.comment).trim();
    return {
      id: record.id,
      ...(record.anchor ? { anchor: record.anchor } : {}),
      selectedHtml: record.selectedHtml,
      selectedText: record.selectedText || ctx.highlightManager.reconstructText(record),
      comment,
      fragmentUrl: record.fragmentUrl,
      ...(comment ? { footnoteIndex: ++footnote } : {})
    };
  });
  if (documentClone) exporter.applyTokens(documentClone, highlights);
  const inlineMarks: [string, number][] = [];
  const highlightIds = highlights.map((h) => h.id);
  const payload = await exporter.buildMarkdown({
    onInlineMark: (id, offset) => {
      inlineMarks.push([id, offset]);
    },
    mode,
    pageTitle: ctx.doc.title || new URL(ctx.url).hostname,
    pageUrl: ctx.url,
    highlights,
    ...(documentClone ? { documentClone } : {})
  });
  return {
    body: splitMarkdown(payload.markdown).body,
    highlightIds,
    ...(mode === 'full' ? { inlineMarks } : {}),
    ...(mode === 'full'
      ? { base: readerClipBody({ pageTitle: ctx.doc.title, pageUrl: ctx.url, highlights }) }
      : {}),
    ids: highlights.filter((h) => h.footnoteIndex).map((h) => h.id)
  };
}

// A full article is the initial editing surface. Only explicit highlights are
// live after the first edit. Never treat later page mutations as user captures.
export async function buildEditedReaderPayload(
  params: ReaderMarkdownParams,
  note: NotebookDraft,
  mode: 'full' | 'highlights'
) {
  const body =
    mode === 'full' && !note.notebookMeta?.reader
      ? (note.notebook ?? '')
      : notebookBody(
          readerClipBody(params),
          note,
          params.highlights.filter((h) => h.footnoteIndex).map((h) => h.id ?? ''),
          params.highlights.map((h) => h.id ?? '')
        );
  const payload = buildReaderDocument(params, mode, body);
  await attachImages(payload, body);
  return payload;
}
export async function appendLegacyNotebook(payload: ReaderMarkdownPayload, note: NotebookDraft) {
  const { prefix, body } = splitMarkdown(payload.markdown);
  const markdown = notebookBody(body, note);
  await attachImages(payload, markdown);
  payload.markdown = prefix + markdown;
}
async function attachImages(payload: ReaderMarkdownPayload, markdown: string) {
  const images = await collectNotebookImages(
    markdown,
    'reader',
    payload.meta?.attachments?.length ?? 0
  );
  if (images.length)
    payload.meta = {
      ...payload.meta,
      attachments: [...(payload.meta?.attachments ?? []), ...images]
    };
}

export { buildReaderFullMarkdown, buildReaderHighlightsMarkdown } from './utils/markdownBuilder';
