import { isPageExit } from '../runtime/contentSessionRegistry';
import { notebookFields } from '@content/shared/panels/notebookDocument';
import { bucketCount, type FeatureTimer } from '../../shared/analytics';
import { VIDEO_TITLE_FALLBACK } from '../../i18n/catalog/runtimeFallbackMessages';
import type {
  SessionDraftEnvelope,
  SessionDraftStatus,
  VideoSessionDraftEnvelope
} from '@shared/sessionDrafts';
import { ownsVideoCaptures, type VideoSessionState } from './sessionState';
import type { VideoHintState } from './videoHintManager';
import type { VideoCapture } from './types';
import type { VideoSessionDraftControllerOptions } from './videoSessionRuntimePorts';
import { hasRequestedTimestampScreenshot } from './screenshotIntent';
import { scheduleRestoredVideoDraftScreenshotHydration } from './videoSessionDraftScreenshotHydration';
import {
  buildVideoSessionDraftPayload,
  createVideoSessionDraftEnvelope,
  type VideoSessionDraftPayloadShape
} from './sessionDrafts';
export type VideoDraftRestoreTelemetryParams = Parameters<
  NonNullable<VideoSessionDraftControllerOptions['trackDraftRestoreEvent']>
>[0];

export function countRequestedDraftScreenshots(captures: readonly VideoCapture[]): number {
  return captures.filter(
    (capture) =>
      capture.kind === 'timestamp' &&
      (hasRequestedTimestampScreenshot(capture) ||
        capture.screenshot !== undefined ||
        capture.screenshotRef !== undefined)
  ).length;
}

export function buildVideoDraftRestoreTelemetryParams(args: {
  captures: readonly VideoCapture[];
  outcome: VideoDraftRestoreTelemetryParams['outcome'];
  restoreTimer: FeatureTimer;
  staleRefCount?: number;
}): VideoDraftRestoreTelemetryParams {
  return {
    capture_count_bucket: bucketCount(args.captures.length),
    screenshot_count_bucket: bucketCount(countRequestedDraftScreenshots(args.captures)),
    outcome: args.outcome,
    ...(args.staleRefCount && args.staleRefCount > 0
      ? { stale_screenshot_ref_count_bucket: bucketCount(args.staleRefCount) }
      : {}),
    duration_bucket: args.restoreTimer.durationBucket()
  };
}

export function readVideoDraftRestoreTelemetryCaptures(
  draft: Pick<SessionDraftEnvelope, 'payload'>
): readonly VideoCapture[] {
  const payload = draft.payload as Partial<VideoSessionDraftPayloadShape>;
  return Array.isArray(payload.captures) ? (payload.captures as VideoCapture[]) : [];
}

export function trackVideoDraftRestoreEvent(
  track: VideoSessionDraftControllerOptions['trackDraftRestoreEvent'],
  params: VideoDraftRestoreTelemetryParams
): void {
  if (track)
    void Promise.resolve(track(params)).catch((error) =>
      console.debug('[VideoSession] Failed to send draft restore analytics event:', error)
    );
}

export function scheduleVideoDraftScreenshotHydration(args: {
  preserveRefs?: boolean;
  captures: VideoCapture[];
  restoreTimer: FeatureTimer;
  options: Pick<
    VideoSessionDraftControllerOptions,
    | 'screenshotCache'
    | 'onScreenshotHydrationStart'
    | 'onScreenshotHydrationChange'
    | 'onScreenshotHydrationSettled'
    | 'trackDraftRestoreEvent'
  >;
  isCurrent: () => boolean;
  scheduleSave: () => Promise<void>;
}): void {
  scheduleRestoredVideoDraftScreenshotHydration({
    preserveRefs: args.preserveRefs ?? false,
    captures: args.captures,
    screenshotCache: args.options.screenshotCache,
    isCurrent: args.isCurrent,
    onScreenshotHydrationStart: args.options.onScreenshotHydrationStart,
    onScreenshotHydrationChange: args.options.onScreenshotHydrationChange,
    onScreenshotHydrationSettled: (result) => {
      args.options.onScreenshotHydrationSettled?.(result);
      if (!result.isCurrent) return;
      trackVideoDraftRestoreEvent(
        args.options.trackDraftRestoreEvent,
        buildVideoDraftRestoreTelemetryParams({
          captures: args.captures,
          outcome: result.failedCount > 0 ? 'failed' : 'completed',
          restoreTimer: args.restoreTimer,
          staleRefCount: result.invalidRefCount + result.staleRefCount
        })
      );
    },
    scheduleSave: args.scheduleSave
  });
}

export function buildVideoDraftEnvelopeFromRuntime(
  runtime: Pick<
    VideoSessionDraftControllerOptions,
    'doc' | 'state' | 'destinationState' | 'sessionDraftStoragePolicy'
  >,
  identity: { draftId: string; activePageUrl: string; pendingStatus: SessionDraftStatus },
  options: {
    status?: SessionDraftStatus;
    allowEmpty?: boolean;
  } = {}
): VideoSessionDraftEnvelope | null {
  const pageUrl = identity.activePageUrl || runtime.doc.location.href;
  if (!ownsVideoCaptures(runtime.state, pageUrl)) throw new Error('VIDEO_DRAFT_OWNER_MISMATCH');
  if (
    !options.allowEmpty &&
    !runtime.state.notebook &&
    !runtime.state.notebookMeta?.pasteFailed &&
    runtime.state.captures.length === 0 &&
    Object.keys(runtime.state.commentDrafts).length === 0 &&
    runtime.destinationState.metadata === undefined
  )
    return null;
  const title = runtime.state.videoTitle || runtime.doc.title || VIDEO_TITLE_FALLBACK;
  return createVideoSessionDraftEnvelope({
    draftId: identity.draftId,
    pageUrl,
    pageTitle: title,
    updatedAt: Date.now(),
    status: options.status ?? identity.pendingStatus,
    payload: buildVideoSessionDraftPayload({
      ...notebookFields(runtime.state),
      captures: runtime.state.captures,
      ...(runtime.state.exportAttempt ? { exportAttempt: runtime.state.exportAttempt } : {}),
      commentDrafts: runtime.state.commentDrafts,
      ...(runtime.destinationState.metadata
        ? { destination: runtime.destinationState.metadata }
        : {}),
      platform: runtime.state.platform,
      videoId: runtime.state.videoId,
      videoUrl: runtime.state.videoUrl || pageUrl,
      canonicalUrl: runtime.state.canonicalUrl || pageUrl,
      videoTitle: title,
      retentionPolicy: runtime.sessionDraftStoragePolicy?.retentionPolicy
    })
  });
}

export function applyVideoSessionCommentDrafts(
  state: VideoSessionState,
  drafts: Record<string, string>,
  options: {
    hydrateDom?: boolean;
    dom?: VideoSessionDraftControllerOptions['dom'] | null;
  } = {}
): void {
  state.commentDrafts = { ...drafts };
  if (options.hydrateDom) options.dom?.setCommentDrafts(state.commentDrafts);
}

export function syncVideoSessionCommentDraftsFromDom(
  state: VideoSessionState,
  dom: VideoSessionDraftControllerOptions['dom']
): Record<string, string> {
  const drafts = dom.readCommentDrafts();
  applyVideoSessionCommentDrafts(state, drafts);
  return { ...state.commentDrafts };
}

export function bindVideoSessionDraftPersistence(
  view: Window,
  flushRestorableDraftNow: () => void,
  flushActiveDraftNow: () => void
): () => void {
  // Chromium can notify hidden *after* pagehide. Do not reopen an
  // already released draft on the way out. A cached page can resume.
  let leaving = false;
  const leave = (event: Event) => {
    if (!isPageExit(event)) {
      flushActiveDraftNow();
      return;
    }
    if (leaving) return;
    leaving = true;
    flushRestorableDraftNow();
  };
  const flushActiveWhenHidden = (): void => {
    if (!leaving && view.document.visibilityState === 'hidden') {
      flushActiveDraftNow();
    }
  };
  view.document.addEventListener('visibilitychange', flushActiveWhenHidden, { passive: true });
  view.addEventListener('pagehide', leave, { capture: true, passive: true });
  return () => {
    view.document.removeEventListener('visibilitychange', flushActiveWhenHidden);
    view.removeEventListener('pagehide', leave, true);
  };
}

export async function flushVideoSessionDraftNow(options: {
  state: VideoSessionState;
  isCleaningUp: boolean;
  syncCommentDrafts: () => void;
  buildDraftEnvelope: () => VideoSessionDraftEnvelope | null;
  removeDraft: () => Promise<void>;
  persistDraft: () => Promise<void>;
  trackSavingState?: boolean;
}): Promise<VideoHintState | null> {
  if (!options.isCleaningUp) {
    options.syncCommentDrafts();
  }

  if (!options.buildDraftEnvelope()) {
    if (options.trackSavingState) {
      options.state.saving = true;
    }
    try {
      await options.removeDraft();
    } finally {
      if (options.trackSavingState) {
        options.state.saving = false;
      }
    }
    return options.state.captures.length ? 'ready' : 'noCaptures';
  }

  if (options.trackSavingState) {
    options.state.saving = true;
  }
  try {
    await options.persistDraft();
  } finally {
    if (options.trackSavingState) {
      options.state.saving = false;
    }
  }
  return options.state.captures.length ? 'ready' : 'noCaptures';
}
