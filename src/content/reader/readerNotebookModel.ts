import { notebookModel } from '../shared/panels/notebookDocument';
import { projectComments } from '../shared/panels/notebookComments';
import type { ReaderSessionOperationContext } from './sessionOperationContext';

export function createReaderNotebook(context: () => ReaderSessionOperationContext) {
  const { state } = context();
  return notebookModel(
    state,
    async () => (await import('./readerNotebook')).readerNotebookSource(context()),
    () => context().persistDraftMutation?.() ?? Promise.resolve(),
    (text, base, ids) => {
      const { highlightManager, panelCoordinator } = context();
      state.notebookMeta = { ...state.notebookMeta, reader: true };
      const changed = new Map<string, string>();
      const aligned = projectComments(text, base, ids, (id, value) => {
        const highlight = state.highlights.find((h) => h.id === id);
        if (!highlight) return;
        highlightManager.updateComment(highlight, value);
        changed.set(id, value);
      });
      if (changed.size) {
        const drafts = panelCoordinator.snapshotCommentDrafts();
        for (const [id, value] of changed) drafts[id] = value;
        panelCoordinator.hydrateCommentDrafts(drafts);
        panelCoordinator.updateHighlights(state.highlights);
      }
      return aligned;
    }
  );
}
