import type { VideoTimestampCapture } from './types';
import { belongsToPart, playingPart } from './platforms/bilibiliParts';
import {
  setTimestampScreenshot,
  trackCanvasEncoding,
  pendingCanvasEncoding
} from './screenshotIntent';
import { VideoScreenshotPreparationRequestStore } from './videoScreenshotPreparationRequestStore';
import { notifyVideoScreenshotPrepared } from './videoScreenshotPreparationCallbacks';
import { VideoScreenshotPreparationCaptureIndex } from './videoScreenshotPreparationCaptureIndex';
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
import { captureVideoFrameScreenshotAsync } from './videoFrameScreenshot';
import type { CreateVideoScreenshotPreparationQueueArgs } from './videoScreenshotPreparationQueueTypes';

const DEFAULT_TOLERANCE_SEC = 0.25;
const DEFAULT_EXPLICIT_VISIBLE_TOLERANCE_SEC = 2;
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
  private readonly captureIndex = new VideoScreenshotPreparationCaptureIndex(() => {
    const captures = this.args.getCaptures();
    const part =
      captures.length &&
      (this.args.getCurrentPart ? this.args.getCurrentPart() : playingPart(this.args.doc));
    return part ? captures.filter((capture) => belongsToPart(capture, part)) : captures;
  }, this.requestStore);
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
      this.detachVisibleVideoListeners();
      this.requestStore.abortAttemptsForVideo(previousVisibleVideo);
      this.visibleVideo = video;
      this.requestStore.resetVisibleAttempts();
      this.attachVisibleVideoListeners();
    }
    this.processRequests();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hiddenRetry.dispose();
    this.detachVisibleVideoListeners();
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
      // New timestamps are floored to seconds; the paused frame can be up to 999 ms later.
      const now = visibleVideo.currentTime;
      const sameSecond =
        Math.floor(now) === capture.timeSec && this.requestStore.hasExplicitVisible(capture.id);
      if (
        !sameSecond &&
        !approximatelyEqualVideoTime(now, capture.timeSec, this.getToleranceSec())
      ) {
        const tolerance = this.getExplicitVisibleTolerance(capture.id, reason, visibleVideo);
        if (tolerance === null || !approximatelyEqualVideoTime(now, capture.timeSec, tolerance)) {
          this.requestStore.clearVisibleAttempted(capture.id);
          continue;
        }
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
        const frame = this.getCaptureFrame()(visibleVideo, capture.timeSec);
        if (!this.args.captureFrame && frame instanceof Promise) {
          releaseFrame = trackCanvasEncoding(capture, frame);
        }
        let screenshot = await frame;
        const detachedCanvas = Boolean(screenshot && releaseFrame);
        if (releaseFrame && !releaseFrame()) continue;
        // A failed encode on a departed part is now actionable, not pending.
        if (releaseFrame && !screenshot && capture.screenshotRequested && this.ownsFrame(capture))
          didUpdate = true;
        releaseFrame = undefined;
        if (!screenshot && ready()) {
          screenshot =
            (await this.args.captureVisibleFrame?.(visibleVideo, capture.timeSec)) ?? null;
          if (!ready()) screenshot = null;
        }
        const valid = detachedCanvas
          ? this.ownsFrame(capture)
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
        setTimestampScreenshot(capture, screenshot);
        notifyVideoScreenshotPrepared(
          this.args.onScreenshotPrepared,
          capture,
          screenshot,
          'visible'
        );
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
      const frame = this.getCaptureFrame()(duplicateVideo, capture.timeSec);
      const release =
        !this.args.captureFrame && frame instanceof Promise
          ? trackCanvasEncoding(capture, frame)
          : undefined;
      const screenshot = await frame;
      if (release) {
        if (!release() || !this.ownsFrame(capture)) return 'aborted';
        if (!screenshot && capture.screenshotRequested) this.args.syncPanel();
      } else if (!this.shouldKeepHiddenDuplicateCapture(capture.id, attempt)) {
        return 'aborted';
      }
      if (!screenshot) {
        return 'failed';
      }
      setTimestampScreenshot(capture, screenshot);
      notifyVideoScreenshotPrepared(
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
      attempt.scope.dispose();
    }
  }
  private ownsFrame(capture: VideoTimestampCapture) {
    return (
      !this.disposed &&
      this.args.getCaptures().includes(capture) &&
      !capture.screenshot &&
      !capture.screenshotRef
    );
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
  private attachVisibleVideoListeners(): void {
    this.syncVisibleVideoListeners('addEventListener');
  }
  private detachVisibleVideoListeners(): void {
    this.syncVisibleVideoListeners('removeEventListener');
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
  private getCaptureFrame() {
    return this.args.captureFrame ?? captureVideoFrameScreenshotAsync;
  }
  private getToleranceSec(): number {
    return this.args.toleranceSec ?? DEFAULT_TOLERANCE_SEC;
  }
  private getTimeoutMs(): number {
    return this.args.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  }

  private getExplicitVisibleTolerance(
    captureId: string,
    reason: 'manual' | 'ready' | 'time',
    visibleVideo: HTMLVideoElement
  ): number | null {
    if (
      reason === 'time' ||
      !this.requestStore.hasExplicitVisible(captureId) ||
      resolveDuplicableVideoSource(visibleVideo, this.args.doc.location.href)
    ) {
      return null;
    }
    return Math.max(this.getToleranceSec(), DEFAULT_EXPLICIT_VISIBLE_TOLERANCE_SEC);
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
