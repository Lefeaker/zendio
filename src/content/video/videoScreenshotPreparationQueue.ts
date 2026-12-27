import { playingPart } from './platforms/bilibiliParts';
import { pendingCanvasEncoding } from './screenshotIntent';
import { VideoScreenshotPreparationRequestStore } from './videoScreenshotPreparationRequestStore';
import { commitPreparedScreenshot } from './videoScreenshotPreparationCallbacks';
import { beginFrameCapture } from './videoFrameScreenshot';
import {
  VideoScreenshotPreparationCaptureIndex,
  visibleCaptureTime
} from './videoScreenshotPreparationCaptureIndex';
import { scheduleHiddenDuplicateCaptures } from './videoScreenshotPreparationHiddenSlots';
import {
  VideoScreenshotHiddenRetryController,
  type HiddenDuplicateCaptureOutcome
} from './videoScreenshotPreparationHiddenRetry';
import { approximatelyEqualVideoTime } from './videoTimeMath';
import {
  hasUsableVideoFrame,
  configureHiddenDuplicateVideo,
  createAbortableVideoScope,
  resolveDuplicableVideoSource,
  seekHiddenVideo,
  waitForUsableVideoFrame,
  type AbortableVideoScope
} from './videoAbortableWait';
import type { CreateVideoScreenshotPreparationQueueArgs } from './videoScreenshotPreparationQueueTypes';

const DEFAULT_TOLERANCE_SEC = 0.25;
const DEFAULT_PROVIDER_TIMEOUT_MS = 1_000;
const VISIBLE_TIME_EVENTS: readonly string[] = ['timeupdate', 'seeked'];
const VISIBLE_READY_EVENTS: readonly string[] = ['loadedmetadata', 'loadeddata', 'canplay'];

export interface VideoScreenshotPreparationQueue {
  request(captureId: string): void;
  requestAll(): void;
  handleVideoElementChange(video: HTMLVideoElement | null): void;
  dispose(): void;
}

interface HiddenDuplicateCaptureAttempt {
  scope: AbortableVideoScope;
  sourceVideo: HTMLVideoElement;
}

class BackgroundVideoScreenshotPreparationQueue implements VideoScreenshotPreparationQueue {
  private visibleVideo: HTMLVideoElement | null = null;
  private disposed = false;
  private readonly requestStore =
    new VideoScreenshotPreparationRequestStore<HiddenDuplicateCaptureAttempt>(
      this.args.__testHooks?.onStateChange
    );
  private readonly captureIndex = new VideoScreenshotPreparationCaptureIndex(
    this.args.getCaptures,
    this.requestStore,
    this.args.getCurrentPart ?? (() => playingPart(this.args.doc))
  );
  private readonly hiddenRetry = new VideoScreenshotHiddenRetryController({
    doc: this.args.doc,
    requestStore: this.requestStore,
    findPendingCapture: (captureId) => this.captureIndex.findPending(captureId),
    syncPanel: this.args.syncPanel,
    processRequests: () => this.processRequests(),
    maxHiddenDuplicateAttempts: this.args.maxHiddenDuplicateAttempts,
    hiddenRetryBackoffMs: this.args.hiddenRetryBackoffMs
  });
  private readonly handleVisibleTimeProgress = () => void this.captureFromVisibleVideo('time');
  private readonly handleVisibleFrameReady = () => void this.captureFromVisibleVideo('ready');
  constructor(private readonly args: CreateVideoScreenshotPreparationQueueArgs) {}
  request(captureId: string): void {
    if (this.disposed) return;
    const capture = this.captureIndex.findPending(captureId);
    if (!capture) {
      this.requestStore.clearTracked(captureId);
      return;
    }
    this.requestStore.track(capture.id);
    this.requestStore.markExplicitVisible(capture.id);
    this.processRequests();
  }
  requestAll(): void {
    if (this.disposed) return;
    this.requestStore.trackAll(this.captureIndex.listPending().map((capture) => capture.id));
    this.captureIndex.pruneTracked();
    this.processRequests();
  }
  handleVideoElementChange(video: HTMLVideoElement | null): void {
    if (this.disposed) return;
    if (this.visibleVideo !== video) {
      const previousVisibleVideo = this.visibleVideo;
      this.syncVisibleVideoListeners('removeEventListener');
      this.requestStore.abortAttemptsForVideo(previousVisibleVideo);
      this.visibleVideo = video;
      this.requestStore.resetVisibleAttempts();
      this.syncVisibleVideoListeners('addEventListener');
    }
    this.processRequests();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hiddenRetry.dispose();
    this.syncVisibleVideoListeners('removeEventListener');
    this.requestStore.disposeAll();
    this.visibleVideo = null;
  }
  private processRequests(): void {
    if (this.disposed) return;
    this.captureIndex.pruneTracked();
    if (this.requestStore.getTrackedIds().length === 0) {
      this.hiddenRetry.clear();
      return;
    }
    void this.captureFromVisibleVideo('manual');
    const visibleVideo = this.resolveVisibleVideo();
    if (!visibleVideo) {
      return;
    }
    const sourceUrl = resolveDuplicableVideoSource(visibleVideo, this.args.doc.location.href);
    if (!sourceUrl) {
      return;
    }
    const operationTime = Date.now();
    scheduleHiddenDuplicateCaptures({
      captures: this.captureIndex.listTrackedPending().filter((c) => !pendingCanvasEncoding(c)),
      sourceVideo: visibleVideo,
      sourceUrl,
      maxConcurrency: this.args.maxHiddenDuplicateConcurrency,
      now: operationTime,
      requestStore: this.requestStore,
      enqueue: (sourceVideo, duplicateSourceUrl, captureId) =>
        this.enqueueHiddenDuplicateCapture(sourceVideo, duplicateSourceUrl, captureId)
    });
    this.hiddenRetry.schedule(operationTime);
  }
  private async captureFromVisibleVideo(reason: 'manual' | 'ready' | 'time'): Promise<void> {
    if (this.disposed || !this.requestStore.getTrackedIds().length) return;
    const visibleVideo = this.resolveVisibleVideo();
    if (!visibleVideo) {
      return;
    }
    let didUpdate = false;
    for (const capture of this.captureIndex.listTrackedPending()) {
      // The previous row may have awaited an encoder across navigation.
      if (this.resolveVisibleVideo() !== visibleVideo) break;
      const now = visibleCaptureTime(visibleVideo, capture.timeSec, {
        explicit: this.requestStore.hasExplicitVisible(capture.id),
        reason,
        tolerance: this.getToleranceSec(),
        pageUrl: this.args.doc.location.href
      });
      if (now === null) {
        this.requestStore.clearVisibleAttempted(capture.id);
        continue;
      }
      if (reason === 'time' && this.requestStore.hasVisibleAttempted(capture.id)) {
        continue;
      }
      if (pendingCanvasEncoding(capture) || this.requestStore.hasVisibleInFlight(capture.id)) {
        continue;
      }
      if (reason === 'time') {
        this.requestStore.markVisibleAttempted(capture.id);
      }
      if (!this.captureIndex.hasTrackedPending(capture.id)) continue;
      this.requestStore.markVisibleInFlight(capture.id);
      let shouldReprocess = false;
      let releaseFrame: (() => boolean) | undefined;
      try {
        const src = visibleVideo.currentSrc;
        const ready = () =>
          this.captureIndex.hasTrackedPending(capture.id) &&
          hasUsableVideoFrame(visibleVideo) &&
          visibleVideo.currentSrc === src &&
          this.resolveVisibleVideo() === visibleVideo &&
          approximatelyEqualVideoTime(visibleVideo.currentTime, now, this.getToleranceSec());
        const task = beginFrameCapture(capture, visibleVideo, this.args.captureFrame);
        releaseFrame = task.release;
        let screenshot = await task.frame;
        const detachedCanvas = Boolean(screenshot && releaseFrame);
        if (releaseFrame && !releaseFrame()) continue;
        // A failed encode on a departed part is now actionable, not pending.
        if (
          releaseFrame &&
          !screenshot &&
          capture.screenshotRequested &&
          !this.disposed &&
          this.captureIndex.ownsFrame(capture)
        )
          didUpdate = true;
        releaseFrame = undefined;
        if (!screenshot && ready()) {
          screenshot =
            (await this.args.captureVisibleFrame?.(visibleVideo, capture.timeSec)) ?? null;
          if (!ready()) screenshot = null;
        }
        const valid = detachedCanvas
          ? this.captureIndex.ownsFrame(capture)
          : this.resolveVisibleVideo() === visibleVideo &&
            visibleVideo.currentSrc === src &&
            this.captureIndex.hasTrackedPending(capture.id);
        if (this.disposed || !valid) {
          shouldReprocess = this.shouldReprocessAfterVisibleCaptureDrop(capture.id, visibleVideo);
          continue;
        }
        if (!screenshot) {
          this.enqueueHiddenDuplicateFallback(visibleVideo, capture.id);
          continue;
        }
        commitPreparedScreenshot(this.args.onScreenshotPrepared, capture, screenshot, 'visible');
        this.requestStore.clearTracked(capture.id);
        didUpdate = true;
      } finally {
        releaseFrame?.();
        this.requestStore.finishVisible(capture.id);
        if (shouldReprocess) {
          this.processRequests();
        }
      }
    }
    if (didUpdate) {
      this.args.syncPanel();
    }
  }
  private enqueueHiddenDuplicateCapture(
    sourceVideo: HTMLVideoElement,
    sourceUrl: string,
    captureId: string
  ): void {
    if (this.disposed || this.requestStore.hasHiddenAttempt(captureId)) {
      return;
    }
    const attempt: HiddenDuplicateCaptureAttempt = {
      sourceVideo,
      scope: createAbortableVideoScope()
    };
    if (!this.requestStore.startHiddenAttempt(captureId, attempt)) {
      return;
    }
    void this.attemptHiddenDuplicateCapture(attempt, sourceUrl, captureId).then((outcome) => {
      this.requestStore.finishHiddenAttempt(captureId, attempt);
      if (!this.disposed) {
        this.hiddenRetry.handleOutcome(captureId, outcome);
      }
      if (this.disposed || this.requestStore.getTrackedIds().length === 0) {
        return;
      }
      this.processRequests();
    });
  }
  private async attemptHiddenDuplicateCapture(
    attempt: HiddenDuplicateCaptureAttempt,
    sourceUrl: string,
    captureId: string
  ): Promise<HiddenDuplicateCaptureOutcome> {
    if (
      attempt.scope.signal.aborted ||
      this.disposed ||
      this.resolveVisibleVideo() !== attempt.sourceVideo
    ) {
      return 'aborted';
    }
    const capture = this.captureIndex.findPending(captureId);
    if (!capture) {
      this.requestStore.clearTracked(captureId);
      return 'aborted';
    }

    const duplicateVideo = this.args.doc.createElement('video');
    configureHiddenDuplicateVideo(duplicateVideo, attempt.sourceVideo, sourceUrl);
    const parent = this.args.doc.body ?? this.args.doc.documentElement;
    parent?.append(duplicateVideo);
    attempt.scope.addCleanup(() => duplicateVideo.remove());

    let release: (() => boolean) | undefined;
    try {
      if (
        !(await waitForUsableVideoFrame(duplicateVideo, this.getTimeoutMs(), attempt.scope.signal))
      ) {
        return 'failed';
      }
      if (
        !(await seekHiddenVideo(
          duplicateVideo,
          capture.timeSec,
          this.getTimeoutMs(),
          attempt.scope.signal
        ))
      ) {
        return 'failed';
      }
      if (
        !(await waitForUsableVideoFrame(duplicateVideo, this.getTimeoutMs(), attempt.scope.signal))
      ) {
        return 'failed';
      }
      if (!this.shouldKeepHiddenDuplicateCapture(capture.id, attempt)) {
        return 'aborted';
      }
      if (pendingCanvasEncoding(capture)) return 'aborted';
      const task = beginFrameCapture(capture, duplicateVideo, this.args.captureFrame);
      release = task.release;
      const screenshot = await task.frame;
      if (release) {
        const current = release();
        release = undefined;
        if (!current || this.disposed || !this.captureIndex.ownsFrame(capture)) return 'aborted';
        if (!screenshot && capture.screenshotRequested) this.args.syncPanel();
      } else if (!this.shouldKeepHiddenDuplicateCapture(capture.id, attempt)) {
        return 'aborted';
      }
      if (!screenshot) {
        return 'failed';
      }
      commitPreparedScreenshot(
        this.args.onScreenshotPrepared,
        capture,
        screenshot,
        'hidden-duplicate'
      );
      this.requestStore.clearTracked(capture.id);
      this.args.syncPanel();
      return 'succeeded';
    } catch (error) {
      console.warn('[VideoSession] Failed to prepare requested screenshot in background:', error);
      return 'failed';
    } finally {
      release?.();
      attempt.scope.dispose();
    }
  }
  private resolveVisibleVideo(): HTMLVideoElement | null {
    const current =
      this.args.getVisibleVideo() ?? (this.args.getCurrentPart ? null : this.visibleVideo);
    return this.args.getCurrentPart?.() && !current?.isConnected ? null : current;
  }
  private shouldKeepHiddenDuplicateCapture(
    captureId: string,
    attempt: HiddenDuplicateCaptureAttempt
  ): boolean {
    return (
      !attempt.scope.signal.aborted &&
      !this.disposed &&
      this.resolveVisibleVideo() === attempt.sourceVideo &&
      this.captureIndex.hasTrackedPending(captureId)
    );
  }
  private syncVisibleVideoListeners(method: 'addEventListener' | 'removeEventListener'): void {
    if (!this.visibleVideo) {
      return;
    }
    for (const eventName of VISIBLE_TIME_EVENTS) {
      this.visibleVideo[method](eventName, this.handleVisibleTimeProgress, true);
    }
    for (const eventName of VISIBLE_READY_EVENTS) {
      this.visibleVideo[method](eventName, this.handleVisibleFrameReady, true);
    }
  }
  private getToleranceSec(): number {
    return this.args.toleranceSec ?? DEFAULT_TOLERANCE_SEC;
  }
  private getTimeoutMs(): number {
    return this.args.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  }

  private shouldReprocessAfterVisibleCaptureDrop(
    captureId: string,
    attemptedVideo: HTMLVideoElement
  ): boolean {
    return (
      !this.disposed &&
      this.captureIndex.hasTrackedPending(captureId) &&
      this.resolveVisibleVideo() !== attemptedVideo
    );
  }
  private enqueueHiddenDuplicateFallback(sourceVideo: HTMLVideoElement, captureId: string): void {
    if (this.disposed || !this.captureIndex.hasTrackedPending(captureId)) {
      return;
    }
    const sourceUrl = resolveDuplicableVideoSource(sourceVideo, this.args.doc.location.href);
    if (sourceUrl) {
      this.enqueueHiddenDuplicateCapture(sourceVideo, sourceUrl, captureId);
    }
  }
}

export function createVideoScreenshotPreparationQueue(
  args: CreateVideoScreenshotPreparationQueueArgs
): VideoScreenshotPreparationQueue {
  return new BackgroundVideoScreenshotPreparationQueue(args);
}
