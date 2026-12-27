import { resolveDuplicableVideoSource } from './videoAbortableWait';
import { approximatelyEqualVideoTime } from './videoTimeMath';
import { belongsToPart } from './platforms/bilibiliParts';
import type { VideoTimestampCapture } from './types';

interface VideoScreenshotPreparationRequestIndexPort {
  getTrackedIds(): string[];
  hasTracked(captureId: string): boolean;
  pruneTracked(pendingIds: ReadonlySet<string>): void;
}

export class VideoScreenshotPreparationCaptureIndex {
  constructor(
    private readonly getCaptures: () => VideoTimestampCapture[],
    private readonly requestStore: VideoScreenshotPreparationRequestIndexPort,
    private readonly getPart?: () => number | undefined
  ) {}

  findPending(id: string): VideoTimestampCapture | null {
    return this.listPending().find((capture) => capture.id === id) ?? null;
  }

  hasTrackedPending(captureId: string): boolean {
    return this.requestStore.hasTracked(captureId) && Boolean(this.findPending(captureId));
  }

  // A canvas already drawn for this row may finish encoding on another part.
  ownsFrame(capture: VideoTimestampCapture) {
    return this.getCaptures().includes(capture) && !capture.screenshot && !capture.screenshotRef;
  }

  listPending(): VideoTimestampCapture[] {
    const captures = this.getCaptures();
    if (!captures.length) return [];
    const part = this.getPart?.();
    return captures.filter(
      // Only a confirmed miss may authorize replacing a previously cached frame.
      (capture) =>
        (!this.getPart || belongsToPart(capture, part)) &&
        !capture.screenshot &&
        !capture.screenshotRef &&
        capture.screenshotPreparationFailed !== true
    );
  }

  listTrackedPending(): VideoTimestampCapture[] {
    const pendingById = new Map(this.listPending().map((capture) => [capture.id, capture]));
    return this.requestStore
      .getTrackedIds()
      .map((id) => pendingById.get(id) ?? null)
      .filter((capture): capture is VideoTimestampCapture => capture !== null);
  }

  pruneTracked(): void {
    this.requestStore.pruneTracked(new Set(this.listPending().map((capture) => capture.id)));
  }
}

// An explicit request may target the paused frame within its whole second.
// Only a non-duplicable player may use the wider manual/ready tolerance.
export function visibleCaptureTime(
  video: HTMLVideoElement,
  timeSec: number,
  criteria: {
    explicit: boolean;
    reason: 'manual' | 'ready' | 'time';
    tolerance: number;
    pageUrl: string;
  }
): number | null {
  const now = video.currentTime;
  if (criteria.explicit && Math.floor(now) === timeSec) return now;
  if (approximatelyEqualVideoTime(now, timeSec, criteria.tolerance)) return now;
  if (
    !criteria.explicit ||
    criteria.reason === 'time' ||
    resolveDuplicableVideoSource(video, criteria.pageUrl)
  )
    return null;
  return approximatelyEqualVideoTime(now, timeSec, Math.max(criteria.tolerance, 2)) ? now : null;
}
