import type { VideoSessionState } from './sessionState';
import type { VideoSessionPlatformController } from './sessionPlatformController';
import type { FragmentHighlightCoordinator } from './fragmentHighlightCoordinator';
import type { VideoHintState } from './videoHintManager';

import { resolveVideoHintState } from './videoSessionSelection';
import { applyVideoSessionCommentDrafts } from './videoSessionDraftSync';
import type { VideoSessionOperationContext } from './videoSessionOperationContext';
import type { VideoSessionDraftController } from './videoSessionDraftController';
import type { VideoScreenshotPreparationCoordinator } from './videoScreenshotPreparationCoordinator';

interface RefreshOptions {
  doc: Document;
  state: VideoSessionState;
  platformController: VideoSessionPlatformController;
  fragmentHighlightCoordinator: FragmentHighlightCoordinator;
  draftController: Pick<
    VideoSessionDraftController,
    'isTrackingPageUrl' | 'flushNow' | 'updateActivePageUrl' | 'scheduleSave'
  >;
  screenshotPreparation: Pick<
    VideoScreenshotPreparationCoordinator,
    'handleVideoElementChange' | 'requestPendingScreenshots'
  >;
  dom: VideoSessionOperationContext['dom'];
  applyHint(state: VideoHintState): void;
  syncPanel(): void;
  waitForIdle(): Promise<void>;
  refreshDestination(): Promise<void>;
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

export async function handleVideoNavigation(options: RefreshOptions): Promise<void> {
  const { state, draftController } = options;
  if (state.switchingVideo || state.ending || state.disconnected) return;
  if (draftController.isTrackingPageUrl(options.doc.location.href))
    return refreshVideoSessionContext(options);

  // A navigation can arrive between a mutation's optimistic apply and
  // its commit. Finish that transaction and hand off the old draft first.
  state.switchingVideo = true;
  try {
    await options.waitForIdle();
    if (state.ending || state.disconnected) return;
    if (
      !draftController.isTrackingPageUrl(options.doc.location.href) &&
      (await draftController.flushNow('restorable')) === 'failure'
    ) {
      options.applyHint('failure');
      return;
    }
    if (state.ending || state.disconnected) return;
    await refreshVideoSessionContext(options);
  } finally {
    state.switchingVideo = false;
  }
  // Use the latest location if another navigation occurred during restore.
  if (state.videoUrl !== options.doc.location.href) return handleVideoNavigation(options);
  options.platformController.updateVideoContext();
  options.syncPanel();
  options.screenshotPreparation.requestPendingScreenshots();
}

export function handleVideoSessionVideoElementChange(
  options: RefreshOptions,
  element: HTMLVideoElement | null
) {
  const { state, platformController, screenshotPreparation } = options;
  const previous = state.videoElement;
  const candidate = state.playback.confirmation;
  if (previous !== element) {
    state.videoElement = element;
    options.applyHint(element ? resolveVideoHintState(true, state.captures.length) : 'noVideo');
  }
  const waiting = state.playback.switching;
  platformController.observePlayback();
  if (
    waiting !== state.playback.switching ||
    (state.playback.switching &&
      (previous !== element || candidate?.load !== state.playback.confirmation?.load))
  ) {
    options.syncPanel();
    if (!state.playback.switching) screenshotPreparation.requestPendingScreenshots();
  }
  screenshotPreparation.handleVideoElementChange(element);
}

export async function refreshVideoSessionContext(options: RefreshOptions) {
  const { state, platformController, fragmentHighlightCoordinator, draftController } = options;
  const result = await platformController.refreshContext();
  options.applyHint(result.hintState);
  options.syncPanel();
  fragmentHighlightCoordinator.ensureStartedForFragments();
  if (result.shouldScheduleFragmentRestore) fragmentHighlightCoordinator.scheduleRestore();
  draftController.updateActivePageUrl(state.videoUrl);
  if (
    result.restoreSource === 'legacy' ||
    (result.restoreSource === 'none' && !state.captures.length)
  ) {
    applyVideoSessionCommentDrafts(state, {}, { hydrateDom: true, dom: options.dom });
  }
  if (result.restoreSource === 'legacy') void draftController.scheduleSave();
  options.screenshotPreparation.requestPendingScreenshots();
  await options.refreshDestination();
}
