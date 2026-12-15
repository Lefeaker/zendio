import { notebookModel, notebookFields } from '../shared/panels/notebookDocument';
import { projectComments } from '../shared/panels/notebookComments';
import type { ReaderSessionOperationContext } from './sessionOperationContext';

export function createReaderNotebook(
  context: () => ReaderSessionOperationContext,
  waitForIdle: () => Promise<void>
) {
  const { state } = context();
  return notebookModel(
    state,
    async () => {
      const { readerNotebookSource } = await import('./readerNotebook');
      await waitForIdle();
      return readerNotebookSource(context());
    },
    () => context().persistDraftMutation?.() ?? Promise.resolve(),
    (text, base, ids) => {
      const { highlightManager, panelCoordinator } = context();
      state.notebookMeta = { ...state.notebookMeta, reader: true };
      const changed = new Set<string>();
      const aligned = projectComments(text, base, ids, (id, value) => {
        const highlight = state.highlights.find((h) => h.id === id);
        if (!highlight) return;
        highlightManager.updateComment(highlight, value);
        changed.add(id);
      });
      if (changed.size) {
        const drafts = panelCoordinator.snapshotCommentDrafts();
        for (const id of changed) delete drafts[id];
        panelCoordinator.hydrateCommentDrafts(drafts);
        panelCoordinator.updateHighlights(state.highlights);
      }
      return aligned;
    }
  );
}

export async function restoredReaderNotebook(
  payload: import('./sessionDrafts').LoadedReaderSessionDraft['payload']
) {
  const note = notebookFields(payload);
  if (
    note.notebookBase !== undefined &&
    (!note.notebookMeta?.reader || note.notebookMeta.detached)
  ) {
    const { restoreReaderBaseline } = await import('./readerNotebook');
    const { url, title, highlights, commentDrafts } = payload;
    restoreReaderBaseline(note, {
      pageTitle: title,
      pageUrl: url,
      highlights: highlights.map((h) => ({ ...h, comment: commentDrafts[h.id] ?? h.comment }))
    });
  }
  return notebookFields(note);
}
