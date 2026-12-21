import { bucketCount } from '../../shared/analytics';
import type { VideoCapture, VideoTimestampCapture } from './types';
import type { VideoCaptureMutationTransaction } from './videoCaptureMutationTypes';
import type { VideoSessionOperationContext } from './videoSessionOperationContext';
import {
  emitVideoUsageEvent,
  requestRequestedScreenshotPreparation,
  restoreRemovedFragmentHighlight,
  restoreTimestampScreenshotState,
  saveVideoSessionCaptures,
  snapshotTimestampScreenshotState
} from './videoCaptureMutationTransaction';
import {
  clearRequestedTimestampScreenshot,
  missingOriginal,
  hasRequestedTimestampScreenshot,
  setRequestedTimestampScreenshot
} from './screenshotIntent';
import {
  collectVideoDraftScreenshotRefs,
  filterUnreferencedVideoDraftScreenshotRefs,
  removeVideoDraftCachedScreenshotRefs
} from './videoSessionDraftScreenshotCache';
import type { VideoScreenshotCacheRef } from '../../shared/videoScreenshotCache/types';

export function runVideoSessionCaptureMutation<Result>(
  context: VideoSessionOperationContext,
  transaction: VideoCaptureMutationTransaction<Result>
): Promise<boolean> {
  if (context.state.ending || context.state.disconnected) return Promise.resolve(false);
  return context.runCaptureMutation(transaction);
}

function cleanupRemovedCaptureScreenshotRefs(
  context: Pick<VideoSessionOperationContext, 'dependencies'>,
  refs: readonly VideoScreenshotCacheRef[]
): void {
  const screenshotCache = context.dependencies.screenshotCacheRepository;
  if (refs.length === 0 || !screenshotCache) return;

  void removeVideoDraftCachedScreenshotRefs(refs, screenshotCache).catch((error) => {
    console.warn(
      '[VideoSession] Failed to remove cached screenshot after capture deletion:',
      error
    );
  });
}

// A user can queue another submit and then type the first value again.
const latestSubmit = new WeakMap<VideoCapture, symbol>();

export async function submitVideoSessionCaptureEdit(
  context: VideoSessionOperationContext,
  id: string,
  comment: string
): Promise<void> {
  if (context.state.ending || context.state.disconnected) return;
  await commitVideoSessionCaptureEdit(context, id, comment);
}

export async function commitVideoSessionCaptureEdit(
  context: VideoSessionOperationContext,
  id: string,
  comment: string
): Promise<boolean> {
  const target = context.state.captures.find((capture) => capture.id === id);
  if (!target) return false;
  const submission = Symbol();
  latestSubmit.set(target, submission);
  const submittedDraft = context.state.commentDrafts[id];
  let applied = false;

  return context.runCaptureMutation({
    apply: () => {
      if (!context.state.captures.includes(target)) return null;
      const previousDraft = context.state.commentDrafts[id];
      const syncedDraft = context.drafts.syncCommentDrafts()[id];
      // Reverting to the current comment removes the diff while this Enter
      // waits. It becomes a real draft again as soon as we apply the queued edit.
      const reverted = syncedDraft === undefined && submittedDraft === comment;
      const draftToRestore = reverted ? target.comment : (syncedDraft ?? previousDraft);
      if (syncedDraft === comment) delete context.state.commentDrafts[id];
      const previousComment = target.comment;
      target.comment = comment.trim();
      applied = true;
      return { previousComment, previousDraft: draftToRestore, reverted };
    },
    afterApply: (result) => {
      if (!result) return;
      context.syncPanel();
      if (result.reverted) {
        context.state.commentDrafts[id] = result.previousComment;
        context.dom.setCommentDrafts(context.state.commentDrafts);
      }
      context.applyHint('saving');
    },
    save: () => (applied ? saveVideoSessionCaptures(context) : Promise.resolve(null)),
    commit: (result) => {
      if (!result || !context.state.captures.includes(target)) return;
      // The textarea stays editable while this mutation waits for storage.
      const draft = context.drafts.syncCommentDrafts()[id];
      if (latestSubmit.get(target) === submission && (draft === undefined || draft === comment)) {
        context.playbackEditLease.release(id, true);
        context.dom.stopEditing(id);
      }
      context.syncPanel();
    },
    rollback: (result) => {
      if (!result || !context.state.captures.includes(target)) return;
      const { previousComment, previousDraft: draftSnapshot } = result;
      const latest = context.drafts.syncCommentDrafts()[id];
      target.comment = previousComment;
      context.syncPanel();
      if (latest === undefined && draftSnapshot !== undefined) {
        // Reconcile against the rolled-back comment before restoring its editor.
        context.state.commentDrafts[id] = draftSnapshot;
        context.dom.setCommentDrafts(context.state.commentDrafts);
      }
      context.applyHint('failure');
    },
    onSaveError: (error) => {
      console.warn('[VideoSession] Failed to save capture edit:', error);
    }
  });
}

export function removeVideoSessionCapture(context: VideoSessionOperationContext, id: string): void {
  if (!context.state.captures.some((capture) => capture.id === id)) return;
  let applied = false;
  const saveTask = runVideoSessionCaptureMutation(context, {
    apply: () => {
      const index = context.state.captures.findIndex((capture) => capture.id === id);
      if (index === -1) return null;
      const previousDraft = context.state.commentDrafts[id];
      context.drafts.syncCommentDrafts();
      const syncedDraft = context.state.commentDrafts[id];
      const draftToRestore = syncedDraft ?? previousDraft;
      delete context.state.commentDrafts[id];
      const [removed] = context.state.captures.splice(index, 1);
      if (!removed) return null;
      const removedScreenshotRefs =
        removed.kind === 'timestamp' ? collectVideoDraftScreenshotRefs([removed]) : [];
      context.playbackEditLease.release(id, false);
      if (removed.kind === 'fragment' && removed.wrapperId) {
        context.fragmentHighlighter.removeById(removed.wrapperId);
      }
      context.fragmentHighlightCoordinator.stopIfNoFragments();
      applied = true;
      return { removed, previousDraft: draftToRestore, index, removedScreenshotRefs };
    },
    afterApply: (result) => {
      if (!result) {
        return;
      }
      context.syncPanel();
      context.applyHint('saving');
    },
    save: () => (applied ? saveVideoSessionCaptures(context) : Promise.resolve(null)),
    commit: (result) => {
      if (!result) {
        return;
      }
      context.syncPanel();
      emitVideoUsageEvent(context.dependencies, 'video_capture_removed', {
        capture_count_bucket: bucketCount(context.state.captures.length)
      });
      cleanupRemovedCaptureScreenshotRefs(
        context,
        filterUnreferencedVideoDraftScreenshotRefs(
          result.removedScreenshotRefs,
          context.state.captures
        )
      );
    },
    rollback: (result) => {
      if (!result) {
        return;
      }
      const { removed, previousDraft: draftSnapshot, index } = result;
      context.state.captures.splice(index, 0, removed);
      if (draftSnapshot !== undefined) {
        context.state.commentDrafts[id] = draftSnapshot;
      }
      restoreRemovedFragmentHighlight(context, removed);
      context.syncPanel();
      context.applyHint('failure');
    },
    onSaveError: (error) => {
      console.warn('[VideoSession] Failed to save captures after removal:', error);
    }
  });
  void saveTask;
}

export async function toggleVideoSessionCaptureScreenshot(
  context: VideoSessionOperationContext,
  id: string
): Promise<void> {
  if (
    !context.state.captures.some((capture) => capture.kind === 'timestamp' && capture.id === id)
  ) {
    return;
  }
  let applied = false;
  await runVideoSessionCaptureMutation(context, {
    apply: () => {
      const target = context.state.captures.find(
        (capture): capture is VideoTimestampCapture =>
          capture.kind === 'timestamp' && capture.id === id
      );
      if (!target) {
        return null;
      }
      const previousScreenshotState = snapshotTimestampScreenshotState(target);
      const missing = missingOriginal(target);
      const shouldPrepareScreenshot = missing
        ? !target.screenshotRequested
        : !hasRequestedTimestampScreenshot(target);
      if (shouldPrepareScreenshot) {
        if (missing) delete target.screenshotRef;
        setRequestedTimestampScreenshot(target, null);
      } else if (missing) {
        // Keep the missing reference as a barrier to background recapture.
        delete target.screenshotRequested;
      } else {
        clearRequestedTimestampScreenshot(target);
      }
      applied = true;
      return { target, previousScreenshotState, shouldPrepareScreenshot };
    },
    afterApply: (result) => {
      if (!result) {
        return;
      }
      context.syncPanel();
      context.applyHint('saving');
    },
    save: () => (applied ? saveVideoSessionCaptures(context) : Promise.resolve(null)),
    commit: (result) => {
      if (!result) {
        return;
      }
      context.syncPanel();
      if (result.shouldPrepareScreenshot && !result.target.screenshot) {
        requestRequestedScreenshotPreparation(context, result.target.id);
      }
    },
    rollback: (result) => {
      if (!result) {
        return;
      }
      restoreTimestampScreenshotState(result.target, result.previousScreenshotState);
      context.syncPanel();
      context.applyHint('failure');
    },
    onSaveError: (error) => {
      console.warn('[VideoSession] Failed to save screenshot toggle:', error);
    }
  });
}
