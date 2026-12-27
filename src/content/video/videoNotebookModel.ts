import { timestampScreenshotState } from './screenshotIntent';
import { unavailableScreenshotPart } from './platforms/bilibiliParts';
import { videoNotebookSource } from './videoNotebookBody';
import { projectComments } from '../shared/panels/notebookComments';
import { notebookModel } from '../shared/panels/notebookDocument';
import type { NotebookModel } from '../shared/panels/sessionNotebook';
import { focusVideoSessionCapture } from './sessionOperations';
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
      screenshotState: (capture) => timestampScreenshotState(capture, state.currentPart),
      screenshotRequiresPart: (capture) => unavailableScreenshotPart(capture, state.currentPart),
      focusTimestamp: (id) => focusVideoSessionCapture(context(), id),
      // Visibility is part of the editor's next Markdown write. A separate
      // queued capture mutation can persist an earlier undo after a redo.
      hideTimestamp: (id, hidden) => {
        const capture = state.captures.find((item) => item.id === id);
        if (capture?.kind !== 'timestamp') return;
        if (hidden) capture.notebookTimestampHidden = true;
        else delete capture.notebookTimestampHidden;
      }
    }
  };
}
