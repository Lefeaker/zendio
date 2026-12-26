import { waitForRestoredFrames } from './videoSessionDraftScreenshotHydration';
import { videoSaveReceipt } from '../runtime/supportProgress';
import { notebookFields, notebookBody } from '@content/shared/panels/notebookDocument';
import { snapshotVideoExportCaptures } from './videoSessionExporter';
import {
  canContinueVideoExport,
  prepareVideoExportScreenshots,
  hasVideoExportSource,
  needsOriginalScreenshot,
  screenshotRecoveryNotice,
  showMissingScreenshot,
  prepareVideoRecoveryCaptures,
  videoExportSnapshotId
} from './videoSessionExportRecovery';
import {
  createSessionExportAttempt,
  prepareSessionExportDispatch
} from '../../shared/sessionDrafts/exportAttempt';
import { ClipSaveError, readClipSaveResult } from '../../shared/types/clipResult';
import {
  decideSessionExportRecovery,
  resolveSessionExportFailure
} from '../sessionDrafts/sessionExportRecovery';
import {
  clearSessionExportNotice,
  showSessionExportNotice
} from '../shared/panels/sessionPanelRecovery';
import { generateTextFragmentUrl } from '../clipper/utils/textFragment';
import { bucketCount, createFeatureTimer, type AnalyticsSource } from '../../shared/analytics';
import type { VideoFragmentCapture, VideoTimestampCapture } from './types';
import { ownsVideoCaptures, type VideoSessionState } from './sessionState';
import type { FragmentHighlighter } from './fragmentHighlighter';
import { clearVideoSession } from '../runtime/contentSessionRegistry';
import type { ReaderHighlightTheme } from '../../shared/types/options';
import { focusFragmentCapture, focusTimestampCapture } from './videoSessionCaptureFocus';
import {
  createVideoTimestampCapture,
  rollbackVideoTimestampCaptureMutation
} from './videoTimestampCaptureTransaction';
import type { VideoSessionOperationContext } from './videoSessionOperationContext';
import {
  emitVideoUsageEvent,
  countVideoRequestedScreenshots,
  mapVideoAnalyticsPlatform,
  requestRequestedScreenshotPreparation,
  resolveVideoExportDestination,
  resolveVideoFailureCategory,
  resolveVideoSessionDurationBucket,
  rollbackVideoSessionFragmentAdd,
  saveVideoSessionCaptures
} from './videoCaptureMutationTransaction';
import { runVideoSessionCaptureMutation } from './videoSessionCaptureMutations';

export function beginVideoSessionAnalytics(
  context: VideoSessionOperationContext,
  source: AnalyticsSource = 'unknown'
): void {
  context.state.analyticsTimer = createFeatureTimer();
  emitVideoUsageEvent(context.dependencies, 'video_session_started', {
    platform: mapVideoAnalyticsPlatform(context.state.platform),
    source
  });
}

// Both quick submit and the panel must sample current selection metadata.
// A late counter or data-key update need not add a DOM element.
export function resolveCaptureVideo(context: VideoSessionOperationContext) {
  const { state } = context;
  const waiting = state.playback?.switching;
  const part = state.currentPart;
  const candidate = state.playback?.confirmation;
  if (!context.updateVideoContext()) return null;
  const video = context.findVideoElement();
  if (
    state.platform === 'bilibili' &&
    (waiting !== state.playback?.switching ||
      part !== state.currentPart ||
      candidate?.load !== state.playback?.confirmation?.load)
  )
    context.syncPanel();
  return video;
}

export async function handleVideoSessionAddCapture(
  context: VideoSessionOperationContext,
  options: {
    comment?: string;
    captureScreenshot?: boolean;
    pauseVideo?: boolean;
    beginEditing?: boolean;
    resumePlayback?: boolean;
    collapseAfterCapture?: boolean;
  } = {}
): Promise<VideoTimestampCapture | null> {
  if (context.state.exporting || context.state.ending || context.state.disconnected) {
    return null;
  }

  context.drafts.syncCommentDrafts();
  const video = resolveCaptureVideo(context);
  if (
    !video ||
    (context.state.platform === 'bilibili' && (video.currentSrc || video.src) && !video.readyState)
  ) {
    context.applyHint('noVideo');
    return null;
  }

  const shouldLeasePlayback = Boolean(options.pauseVideo && options.beginEditing !== false);
  if (options.pauseVideo && !shouldLeasePlayback && typeof video.pause === 'function') {
    video.pause();
  }

  const currentTime = Math.floor(video.currentTime || 0);
  if (!Number.isFinite(currentTime) || currentTime < 0) {
    context.applyHint('failure');
    return null;
  }

  const shareUrl = context.buildTimestampUrl(currentTime);
  if (!shareUrl) {
    context.applyHint('failure');
    return null;
  }

  const capture = createVideoTimestampCapture({
    video,
    currentTime,
    shareUrl,
    comment: options.comment,
    captureScreenshot: options.captureScreenshot
  });

  if (context.state.platform === 'bilibili') context.state.playback.remember(capture);
  const saved = await runVideoSessionCaptureMutation(context, {
    apply: () => {
      context.state.captures.push(capture);
      if (shouldLeasePlayback) {
        context.playbackEditLease.begin(capture.id);
      }
      if (options.collapseAfterCapture) {
        context.dom.collapsePanel();
      }
      return capture;
    },
    afterApply: () => {
      context.syncPanel();
      context.applyHint('saving');
    },
    save: () => saveVideoSessionCaptures(context),
    commit: () => {
      if (!capture.screenshot) {
        requestRequestedScreenshotPreparation(context, capture.id);
      }
      emitVideoUsageEvent(context.dependencies, 'video_timestamp_added', {
        capture_count_bucket: bucketCount(context.state.captures.length)
      });
      context.syncPanel();
      // The optimistic row is already editable while the initial save is in flight.
      if (context.state.commentDrafts[capture.id] === undefined) {
        if (options.beginEditing !== false) {
          context.dom.beginEditingCapture(capture.id, capture.comment);
        } else {
          context.dom.stopEditing(capture.id);
        }
      }
      if (options.resumePlayback && typeof video.play === 'function') {
        void Promise.resolve(video.play()).catch(() => undefined);
      }
    },
    rollback: () => {
      rollbackVideoTimestampCaptureMutation(context, capture, shouldLeasePlayback);
    },
    onSaveError: (error) => {
      console.warn('[VideoSession] Failed to save timestamp capture:', error);
    }
  });
  if (!saved) {
    return null;
  }
  return capture;
}

export function ingestVideoSessionTextCapture(
  context: VideoSessionOperationContext,
  selectedHtml: string,
  selectedText: string,
  comment: string,
  selectionRange?: Range
): void {
  if (context.state.ending || context.state.disconnected || context.state.exporting) return;
  context.drafts.syncCommentDrafts();
  if (!context.updateVideoContext()) return;
  const normalizedText = selectedText.replace(/\s+/g, ' ').trim();
  if (!normalizedText) {
    return;
  }

  const commentTrimmed = comment.trim();
  const now = Date.now();
  const fragmentUrl = generateTextFragmentUrl(
    context.state.canonicalUrl || context.doc.location.href,
    normalizedText
  );
  const capture: VideoFragmentCapture = {
    kind: 'fragment',
    id: `aiob-video-fragment-${now}-${Math.random().toString(16).slice(2)}`,
    comment: commentTrimmed,
    selectedText: normalizedText,
    selectedHtml,
    fragmentUrl,
    createdAt: now
  };

  if (selectionRange) {
    try {
      const cloned = selectionRange.cloneRange();
      const wrapperId =
        context.state.platformAdapter?.highlight(cloned, capture.id, fragmentUrl) ??
        context.fragmentHighlighter.highlightRange(cloned, capture.id, fragmentUrl);
      if (wrapperId !== undefined) {
        capture.wrapperId = wrapperId;
      }
    } catch (error) {
      console.warn('[VideoSession] Failed to highlight selection range:', error);
    }
  }
  if (!capture.wrapperId) {
    try {
      const newWrapperId = context.state.platformAdapter?.restoreHighlight(capture);
      if (newWrapperId !== undefined) {
        capture.wrapperId = newWrapperId;
      }
    } catch (error) {
      console.warn('[VideoSession] Failed to ensure fragment highlight:', error);
    }
  }

  const saveTask = runVideoSessionCaptureMutation(context, {
    apply: () => {
      context.state.captures.push(capture);
      context.fragmentHighlightCoordinator.ensureStartedForFragments();
      context.fragmentHighlightCoordinator.scheduleRestore();
      return capture;
    },
    afterApply: () => {
      context.syncPanel();
      focusVideoSessionCapture(context, capture.id);
      context.applyHint('saving');
      context.dom.beginEditingCapture(capture.id, capture.comment);
    },
    save: () => saveVideoSessionCaptures(context),
    commit: () => {
      context.syncPanel();
      emitVideoUsageEvent(context.dependencies, 'video_fragment_added', {
        capture_count_bucket: bucketCount(context.state.captures.length)
      });
    },
    rollback: () => {
      rollbackVideoSessionFragmentAdd(context, capture);
      context.fragmentHighlightCoordinator.stopIfNoFragments();
    },
    onSaveError: (error) => {
      console.warn('[VideoSession] Failed to save fragment capture:', error);
    }
  });
  void saveTask;
}

export function focusVideoSessionCapture(context: VideoSessionOperationContext, id: string): void {
  const target = context.state.captures.find((capture) => capture.id === id);
  if (!target) {
    return;
  }
  if (target.kind === 'timestamp') {
    const video =
      context.state.platform === 'bilibili'
        ? resolveCaptureVideo(context)
        : context.findVideoElement();
    focusTimestampCapture(context, target, video);
  } else {
    focusFragmentCapture(context, target);
  }
}

// A restored panel can render before the cache answers. Revoke an invalid
// continuation when the required frame is known to be missing.
export function syncHydratedVideoPanel(context: VideoSessionOperationContext): void {
  context.syncPanel();
  const { state } = context;
  if (
    state.exportAttempt?.attachmentProgress &&
    !state.exporting &&
    !state.exportDispatched &&
    !canContinueVideoExport(context)
  ) {
    showVideoExportRecovery(context);
  }
}

export function showVideoExportRecovery(context: VideoSessionOperationContext): void {
  showSessionExportNotice(
    context.doc,
    'video',
    'saveResultUnknown',
    context.resumeExport,
    context.state.exportAttempt,
    canContinueVideoExport(context)
  );
}

async function persistVideoExportAttempt(context: VideoSessionOperationContext): Promise<void> {
  if ((await context.drafts.flushNow('active')) === 'failure')
    throw new Error('SESSION_DRAFT_SAVE_FAILED');
}

export async function finishVideoSession(
  context: VideoSessionOperationContext,
  onCleanup: () => void
): Promise<void> {
  const { state } = context;
  if (state.exporting || state.saving || !(await waitForRestoredFrames(state))) return;
  if (!context.state.captures.length && !notebookBody('', context.state, []).trim()) {
    context.applyHint('noCaptures');
    return;
  }

  context.drafts.syncCommentDrafts();
  if (!context.updateVideoContext() || !ownsVideoCaptures(state)) {
    context.applyHint('failure');
    return;
  }
  const owner = state.storageKey;
  const exportDestination = context.getExportDestinationMetadata?.();
  const previousAttempt = context.state.exportAttempt;
  const recoveryAction = context.state.exportRecoveryAction;
  context.state.exportRecoveryAction = undefined;
  if (previousAttempt && !context.state.exportDispatched) {
    const decision = decideSessionExportRecovery(
      previousAttempt,
      recoveryAction,
      () => videoExportSnapshotId(context),
      () => hasVideoExportSource(context)
    );
    if (decision === 'prompt') {
      showVideoExportRecovery(context);
      return;
    }
    if (decision === 'unavailable') {
      showSessionExportNotice(
        context.doc,
        'video',
        'saveContinuationUnavailable',
        context.resumeExport,
        previousAttempt
      );
      return;
    }
    if (decision === 'save-again' || decision === 'changed') {
      context.state.exportAttempt = undefined;
      context.state.frozenExportPayload = undefined;
      if (decision === 'changed') {
        await persistVideoExportAttempt(context);
        showSessionExportNotice(context.doc, 'video', 'saveRecoveryChanged');
        return;
      }
    } else if (decision === 'confirmed') {
      context.state.exportDispatched = true;
      context.state.frozenExportPayload = undefined;
    }
  }
  if (!context.state.exportDispatched && showMissingScreenshot(context)) return;
  if (
    !context.state.exportDispatched &&
    (!(await prepareVideoExportScreenshots(context)) || state.exporting)
  )
    return;
  if (owner !== state.storageKey || !context.updateVideoContext() || !ownsVideoCaptures(state)) {
    context.applyHint('failure');
    return;
  }
  clearSessionExportNotice(context.doc, 'video');
  let writeRequested = false;
  let receipt: ReturnType<typeof videoSaveReceipt>;
  context.state.exporting = true;
  context.applyHint('exporting');
  context.dependencies.showSupportProgress?.({
    value: 10,
    message: {
      key: 'supportProgressVideoPreparing',
      fallback: 'Preparing video export'
    }
  });

  try {
    context.dependencies.showSupportProgress?.({
      value: 34,
      message: {
        key: 'supportProgressVideoGenerating',
        fallback: 'Generating video note'
      }
    });
    context.dependencies.showSupportProgress?.({
      value: 70,
      message: {
        key: 'supportProgressVideoWriting',
        fallback: 'Writing to Obsidian'
      }
    });
    if (!context.state.exportDispatched) {
      const attempt =
        recoveryAction === 'continue' && previousAttempt
          ? previousAttempt
          : {
              ...createSessionExportAttempt(
                videoExportSnapshotId(context),
                context.getExportTargetPreview?.()
              ),
              rebuild: 'video-v1' as const
            };
      const exportInput = {
        ...notebookFields(context.state),
        onPrepared: async (
          payload: import('../../shared/repositories/IVideoRepository').VideoClipData
        ) => {
          context.state.frozenExportPayload = payload;
          context.state.exportAttempt = prepareSessionExportDispatch(attempt);
          await persistVideoExportAttempt(context);
          writeRequested = true;
        },
        operationId: attempt.operationId,
        exportStartedAt: attempt.startedAt,
        captures:
          recoveryAction === 'continue' && !context.state.frozenExportPayload
            ? await prepareVideoRecoveryCaptures(context)
            : snapshotVideoExportCaptures(context.state.captures),
        ...(recoveryAction === 'continue' && attempt.attachmentProgress
          ? { attachmentProgress: attempt.attachmentProgress }
          : {}),
        currentPart: context.state.currentPart,
        videoTitle: context.state.videoTitle,
        canonicalUrl: context.state.canonicalUrl || '',
        videoUrl: context.state.videoUrl,
        platform: context.state.platform,
        messages: context.messages,
        storageKey: context.state.storageKey,
        ...(exportDestination ? { exportDestination: { ...exportDestination } } : {})
      };
      const frozenPayload = recoveryAction === 'continue' && context.state.frozenExportPayload;
      if (frozenPayload) await exportInput.onPrepared(frozenPayload);
      const result = readClipSaveResult(
        await (frozenPayload
          ? context.exporter.sendPrepared(frozenPayload, attempt.attachmentProgress)
          : context.exporter.export(exportInput))
      );
      if (!result.success) throw new ClipSaveError(result);
      receipt = videoSaveReceipt(result);
      if (videoExportSnapshotId(context) === attempt.snapshotId) {
        context.state.exportDispatched = true;
        context.state.exportAttempt = {
          ...attempt,
          outcome: 'saved',
          ...(result.filePath ? { filePath: result.filePath } : {})
        };
        await persistVideoExportAttempt(context);
        context.drafts.syncCommentDrafts();
      }
      context.state.frozenExportPayload = undefined;
      // A delayed confirmation can outlive an edit made after the PUT.
      if (
        !context.state.exportDispatched ||
        videoExportSnapshotId(context) !== attempt.snapshotId
      ) {
        context.state.exportDispatched = false;
        context.state.exportAttempt = undefined;
        await persistVideoExportAttempt(context);
        showSessionExportNotice(context.doc, 'video', 'saveRecoveryChanged');
        context.state.exporting = false;
        return;
      }
    }
    const terminalized = await context.drafts.finalizeTerminal('exported');
    if (!terminalized) {
      context.dependencies.showSupportProgress?.({
        value: 100,
        variant: 'failure'
      });
      context.applyHint('failure');
      context.state.exporting = false;
      return;
    }
    context.dependencies.showSupportProgress?.({
      value: 100,
      variant: 'success',
      ...(receipt && { receipt })
    });
    emitVideoUsageEvent(context.dependencies, 'video_exported', {
      platform: mapVideoAnalyticsPlatform(context.state.platform),
      destination: resolveVideoExportDestination(exportDestination),
      duration_bucket: resolveVideoSessionDurationBucket(context.state),
      capture_count_bucket: bucketCount(context.state.captures.length),
      screenshot_count_bucket: bucketCount(countVideoRequestedScreenshots(context.state.captures))
    });
    onCleanup();
  } catch (error) {
    console.error('[VideoSession] Export failed:', error);
    const category = resolveVideoFailureCategory(error);
    const { failure, update } = resolveSessionExportFailure({
      result: error instanceof ClipSaveError ? error.result : undefined,
      category,
      writeRequested,
      continuation: recoveryAction === 'continue' ? previousAttempt : undefined,
      state: context.state
    });
    if (update) {
      context.state.exportAttempt = update.attempt;
      if (update.discardPayload) context.state.frozenExportPayload = undefined;
      await persistVideoExportAttempt(context).catch(() => undefined);
    }
    if (!context.state.exportDispatched)
      showSessionExportNotice(
        context.doc,
        'video',
        !writeRequested && !previousAttempt && needsOriginalScreenshot(context)
          ? screenshotRecoveryNotice(context)
          : error instanceof Error && error.message === 'CLIP_EXPORT_SNAPSHOT_UNAVAILABLE'
            ? 'saveContinuationUnavailable'
            : !writeRequested && failure.message.key === 'saveFailureGeneric'
              ? 'saveFailureWrite'
              : failure.message.key,
        failure.outcome === 'unknown' ? context.resumeExport : undefined,
        context.state.exportAttempt,
        canContinueVideoExport(context)
      );
    context.dependencies.showSupportProgress?.({
      value: 100,
      variant: 'failure'
    });
    emitVideoUsageEvent(context.dependencies, 'video_export_failed', {
      platform: mapVideoAnalyticsPlatform(context.state.platform),
      destination: resolveVideoExportDestination(exportDestination),
      failure_category: category
    });
    context.applyHint('failure');
    context.state.exporting = false;
  }
}

export async function cancelVideoSession(
  context: VideoSessionOperationContext,
  onCleanup: () => void,
  source?: 'button'
): Promise<void> {
  if (context.state.exporting) {
    return;
  }
  context.state.exporting = true;
  const terminalized = await context.drafts.finalizeTerminal(
    context.state.exportDispatched ? 'exported' : 'discarded',
    source
  );
  if (!terminalized) {
    context.state.exporting = false;
    context.applyHint('failure');
    return;
  }
  emitVideoUsageEvent(context.dependencies, 'video_session_cancelled', {
    platform: mapVideoAnalyticsPlatform(context.state.platform),
    duration_bucket: resolveVideoSessionDurationBucket(context.state)
  });
  onCleanup();
}

export function cleanupVideoSession(context: VideoSessionOperationContext): void {
  context.playbackEditLease.reset();
  context.lifecycle.stop();
  context.state.stopOptionsWatcher?.();
  context.state.stopOptionsWatcher = null;
  context.state.stopLanguageWatcher?.();
  context.state.stopLanguageWatcher = null;
  context.fragmentHighlightCoordinator.updateAdapter(null);
  context.fragmentHighlightCoordinator.stop();
  context.platformController.dispose();
  context.fragmentHighlighter.reset();
  context.shadowSelectionBridge.reset();
  context.pendingSelection.reset();
  context.state.suppressSelectionCapture = false;
  context.selectionCaptureController.stop();
  context.fragmentSelectionController.handleWindowBlur();
  context.dom.destroy();

  clearVideoSession(context.session, context.doc);
  context.state.videoElement = null;
  context.state.exporting = false;
  context.state.exportDispatched = false;
  context.state.exportAttempt = undefined;
  context.state.exportRecoveryAction = undefined;
  context.state.frozenExportPayload = undefined;
  context.state.ending = false;
  context.state.saving = false;
  context.state.analyticsTimer = null;
  context.state.commentDrafts = {};
  context.hintManager.apply('noVideo', { videoAvailable: false, hasCaptures: false });

  for (const capture of context.state.captures) {
    if (capture.kind === 'fragment' && capture.wrapperId) {
      context.fragmentHighlighter.removeById(capture.wrapperId);
    }
  }
  context.state.captures = [];
}

export function applyVideoSessionHighlightTheme(
  state: VideoSessionState,
  fragmentHighlighter: FragmentHighlighter,
  theme: ReaderHighlightTheme
): void {
  fragmentHighlighter.setTheme(theme);
  const wrapperIds = state.captures
    .filter((capture): capture is VideoFragmentCapture => capture.kind === 'fragment')
    .map((capture) => capture.wrapperId)
    .filter((id): id is string => Boolean(id));
  if (wrapperIds.length) {
    fragmentHighlighter.decorateExisting(wrapperIds);
  }
}
