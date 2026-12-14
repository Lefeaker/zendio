import type { ReaderSessionOperationContext } from './sessionOperationContext';
import type { ReaderMarkdownPayload } from './utils/markdownBuilder';
import { collectNotebookImages } from '../shared/panels/notebookImages';
import { splitMarkdown, notebookBody, type NotebookDraft } from '../shared/panels/notebookDocument';

export async function readerNotebookSource(ctx: ReaderSessionOperationContext) {
  const { exporter } = ctx.dependencies;
  const drafts = ctx.panelCoordinator.snapshotCommentDrafts();
  const mode = ctx.state.readingConfig.exportMode;
  const documentClone = mode === 'full' ? (ctx.doc.cloneNode(true) as Document) : undefined;
  let footnote = 0;
  const highlights = ctx.state.highlights.map((record) => {
    const comment = (drafts[record.id] ?? record.comment).trim();
    return {
      id: record.id,
      selectedHtml: record.selectedHtml,
      selectedText: ctx.highlightManager.reconstructText(record),
      comment,
      fragmentUrl: record.fragmentUrl,
      ...(comment ? { footnoteIndex: ++footnote } : {})
    };
  });
  if (documentClone) exporter.applyTokens(documentClone, highlights);
  const payload = await exporter.buildMarkdown({
    mode,
    pageTitle: ctx.doc.title || new URL(ctx.url).hostname,
    pageUrl: ctx.url,
    highlights,
    ...(documentClone ? { documentClone } : {})
  });
  return {
    body: splitMarkdown(payload.markdown).body,
    ids: highlights.filter((h) => h.footnoteIndex).map((h) => h.id)
  };
}

export async function applyReaderNotebook(
  payload: ReaderMarkdownPayload,
  note: NotebookDraft,
  ids?: string[]
) {
  const { prefix, body } = splitMarkdown(payload.markdown);
  const markdown = notebookBody(body, note, ids);
  const images = await collectNotebookImages(markdown, 'reader');
  if (images.length)
    payload.meta = {
      ...payload.meta,
      attachments: [...(payload.meta?.attachments ?? []), ...images]
    };
  payload.markdown = prefix + markdown;
}
