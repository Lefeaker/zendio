import { notebookModel } from '../shared/panels/notebookDocument';
import type { NotebookModel } from '../shared/panels/sessionNotebook';
import { focusVideoSessionCapture } from './sessionOperations';
import { hideNotebookTimestamp } from './videoSessionCaptureMutations';
import type { VideoSessionOperationContext } from './videoSessionOperationContext';

export function createVideoNotebook(
  context: () => VideoSessionOperationContext,
  toggleScreenshot: (id: string) => void
): NotebookModel {
  const { state } = context();
  return {
    ...notebookModel(
      state,
      async () => {
        const { videoNotebookSource } = await import('./videoNotebookBody');
        return videoNotebookSource(state, context().messages);
      },
      () => {
        const { drafts, applyHint } = context();
        void drafts.scheduleSave().catch(() => applyHint('failure'));
      }
    ),
    video: {
      readCaptures: () => state.captures.filter((capture) => capture.kind === 'timestamp'),
      toggleScreenshot,
      focusTimestamp: (id) => focusVideoSessionCapture(context(), id),
      hideTimestamp: (id) => void hideNotebookTimestamp(context(), id)
    }
  };
}
