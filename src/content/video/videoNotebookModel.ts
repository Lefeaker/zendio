import { videoNotebookSource } from './videoNotebookBody';
import { projectComments } from '../shared/panels/notebookComments';
import { notebookModel } from '../shared/panels/notebookDocument';
import type { NotebookModel } from '../shared/panels/sessionNotebook';
import { focusVideoSessionCapture } from './sessionOperations';
import { saveVideoSessionCaptures } from './videoCaptureMutationTransaction';
import { runVideoSessionCaptureMutation } from './videoSessionCaptureMutations';
import type { VideoSessionOperationContext } from './videoSessionOperationContext';

export function createVideoNotebook(
  context: () => VideoSessionOperationContext,
  toggleScreenshot: (id: string) => void,
  waitForIdle: () => Promise<void>
): NotebookModel {
  const { state } = context();
  return {
    ...notebookModel(
      state,
      async () => {
        await waitForIdle();
        return videoNotebookSource(state, context().messages);
      },
      () => context().drafts.scheduleSave(),
      (text, base, ids, edit) => {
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
          true,
          new Set(
            state.captures
              .filter((c) => c.kind === 'timestamp' && c.notebookTimestampHidden)
              .map((c) => c.id)
          ),
          edit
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
      hideTimestamp: (id, hidden) => void hideNotebookTimestamp(context(), id, hidden)
    }
  };
}

function hideNotebookTimestamp(context: VideoSessionOperationContext, id: string, hidden: boolean) {
  return runVideoSessionCaptureMutation(context, {
    apply: () => {
      const capture = context.state.captures.find((item) => item.id === id);
      if (capture?.kind !== 'timestamp' || Boolean(capture.notebookTimestampHidden) === hidden)
        return;
      if (hidden) capture.notebookTimestampHidden = true;
      else delete capture.notebookTimestampHidden;
      context.syncPanel();
      return capture;
    },
    save: () => saveVideoSessionCaptures(context),
    rollback: (capture) => {
      if (capture) {
        if (hidden) delete capture.notebookTimestampHidden;
        else capture.notebookTimestampHidden = true;
      }
      context.syncPanel();
      context.applyHint('failure');
    }
  });
}
