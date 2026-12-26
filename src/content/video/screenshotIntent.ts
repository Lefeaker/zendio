import { belongsToPart } from './platforms/bilibiliParts';
import type { VideoScreenshotState } from './application/videoPanelModel';
import type { VideoTimestampCapture } from './types';
import type { VideoScreenshotCacheRef } from '../../shared/videoScreenshotCache/types';

// Only the built-in canvas path copies the frame synchronously before
// asynchronous encoding. A screenshot stays owned by its original row.
type Encoding = Promise<VideoTimestampCapture['screenshot'] | null>;
const encodings = new WeakMap<VideoTimestampCapture, Encoding>();
export function trackCanvasEncoding(capture: VideoTimestampCapture, encoding: Encoding) {
  encodings.set(capture, encoding);
  return () => {
    if (encodings.get(capture) !== encoding) return false;
    encodings.delete(capture);
    return true;
  };
}

export function pendingCanvasEncoding(capture: VideoTimestampCapture) {
  return encodings.get(capture);
}

// A frame is visible before the cache reference used by draft recovery
// is durable. Track the exact screenshot, not a reusable capture ID.
type Frame = NonNullable<VideoTimestampCapture['screenshot']>;
const writes = new WeakMap<Frame, Promise<void>>();

export function trackScreenshotWrite(frame: Frame, write: Promise<void>) {
  writes.set(frame, write);
  const clear = () => {
    if (writes.get(frame) === write) writes.delete(frame);
  };
  void write.then(clear, clear);
}

export function pendingScreenshotWrite(capture: VideoTimestampCapture) {
  return capture.screenshot && writes.get(capture.screenshot);
}

export function timestampScreenshotState(
  capture: VideoTimestampCapture,
  currentPart?: number
): VideoScreenshotState {
  if (!capture.screenshotRequested) return 'off';
  if (capture.screenshot || missingOriginal(capture)) return 'on';
  if (encodings.has(capture)) return 'pending';
  if ((currentPart && capture.screenshotPreparationFailed) || !belongsToPart(capture, currentPart))
    return 'requires-part';
  if (capture.screenshotPreparationFailed) return 'off';
  return 'pending';
}

export function hasRequestedTimestampScreenshot(
  capture: Pick<VideoTimestampCapture, 'screenshotPreparationFailed' | 'screenshotRequested'>
): boolean {
  return capture.screenshotRequested === true && capture.screenshotPreparationFailed !== true;
}

export function setRequestedTimestampScreenshot(
  capture: VideoTimestampCapture,
  screenshot: VideoTimestampCapture['screenshot'] | null
): void {
  capture.screenshotRequested = true;
  clearTimestampScreenshotPreparationFailure(capture);
  if (screenshot) {
    capture.screenshot = screenshot;
  }
}

export function clearRequestedTimestampScreenshot(capture: VideoTimestampCapture): void {
  encodings.delete(capture);
  delete capture.screenshotRequested;
  clearTimestampScreenshotPreparationFailure(capture);
}

export function setTimestampScreenshot(
  capture: VideoTimestampCapture,
  screenshot: NonNullable<VideoTimestampCapture['screenshot']>
): void {
  capture.screenshot = screenshot;
  clearTimestampScreenshotPreparationFailure(capture);
}

export function setTimestampScreenshotRef(
  capture: VideoTimestampCapture,
  ref: VideoScreenshotCacheRef
): void {
  capture.screenshotRef = ref;
}

export function clearTimestampScreenshotRef(capture: VideoTimestampCapture): void {
  delete capture.screenshotRef;
}

export function clearTimestampScreenshot(
  capture: VideoTimestampCapture,
  options: { keepRef?: boolean } = {}
): void {
  delete capture.screenshot;
  clearTimestampScreenshotPreparationFailure(capture);
  if (!options.keepRef) {
    delete capture.screenshotRef;
  }
}

export function markTimestampScreenshotPreparationFailed(capture: VideoTimestampCapture): void {
  capture.screenshotPreparationFailed = true;
}

export function clearTimestampScreenshotPreparationFailure(capture: VideoTimestampCapture): void {
  delete capture.screenshotPreparationFailed;
}

export function missingOriginal(capture: VideoTimestampCapture): boolean {
  return Boolean(
    capture.screenshotRef && !capture.screenshot && capture.screenshotPreparationFailed
  );
}
