import { videoNotebookSource } from './videoNotebookBody';
import { projectComments } from '../shared/panels/notebookComments';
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
      () => Promise.resolve(videoNotebookSource(state, context().messages)),
      () => context().drafts.scheduleSave(),
      (text, base, ids) => {
        let updated = false;
        const aligned = projectComments(
          text,
          base,
          ids,
          (id, comment) => {
            const capture = state.captures.find((c) => c.id === id);
            if (!capture) return;
            capture.comment = comment;
            delete state.commentDrafts[id];
            updated = true;
          },
          true
        );
        if (updated) {
          const ctx = context();
          ctx.dom.setCommentDrafts(state.commentDrafts);
          ctx.syncPanel();
        }
        return aligned;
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
