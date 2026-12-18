/* @vitest-environment jsdom */

import { VideoScreenshotPreparationCaptureIndex } from '@content/video/videoScreenshotPreparationCaptureIndex';
import { describe, expect, it, vi } from 'vitest';
import { VideoSessionState } from '@content/video/sessionState';
import {
  waitForRestoredFrames,
  scheduleRestoredVideoDraftScreenshotHydration
} from '@content/video/videoSessionDraftScreenshotHydration';
import type { VideoCaptureScreenshot, VideoTimestampCapture } from '@content/video/types';
import {
  createVideoScreenshotCacheStorageKey,
  type VideoScreenshotCacheRef
} from '../../../../src/shared/videoScreenshotCache/types';

function createScreenshot(timeSec: number): VideoCaptureScreenshot {
  const blob = new Blob([`frame-${timeSec}`], { type: 'image/jpeg' });
  return {
    id: `shot-${timeSec}`,
    fileName: `shot-${timeSec}.jpg`,
    mimeType: 'image/jpeg',
    capturedAt: timeSec,
    content: {
      kind: 'blob',
      blob,
      byteLength: blob.size
    }
  } as unknown as VideoCaptureScreenshot;
}

function createScreenshotRef(): VideoScreenshotCacheRef {
  return {
    schemaVersion: 1,
    pageKey: 'video-page',
    captureId: 'ts-1',
    id: 'shot-42',
    key: createVideoScreenshotCacheStorageKey({
      pageKey: 'video-page',
      captureId: 'ts-1',
      screenshotId: 'shot-42'
    }),
    fileName: 'shot-42.jpg',
    mimeType: 'image/jpeg',
    byteLength: 8,
    capturedAt: 42,
    expiresAt: 1042
  };
}

function createRestoredCapture(): VideoTimestampCapture {
  return {
    kind: 'timestamp',
    id: 'ts-1',
    timeSec: 42,
    url: 'https://video.example/watch?t=42',
    comment: '',
    createdAt: 42,
    screenshotRequested: true,
    screenshotRef: createScreenshotRef()
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

async function flushAsyncWork(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

describe('videoSessionDraftScreenshotHydration', () => {
  it('still reports settled for stale hydration runs so callers can release suspension', async () => {
    const state = new VideoSessionState('gradient');
    state.captures = [createRestoredCapture()];
    const deferred = createDeferred<VideoCaptureScreenshot | null>();
    const onStart = vi.fn();
    const onChange = vi.fn();
    const onSettled = vi.fn();
    const scheduleSave = vi.fn().mockResolvedValue(undefined);

    scheduleRestoredVideoDraftScreenshotHydration({
      captures: state.captures,
      screenshotCache: {
        load: vi.fn(() => deferred.promise),
        removeMany: vi.fn()
      },
      isCurrent: () => false,
      onScreenshotHydrationStart: onStart,
      onScreenshotHydrationChange: onChange,
      onScreenshotHydrationSettled: onSettled,
      scheduleSave
    });

    const waiting = waitForRestoredFrames(state);
    deferred.resolve(createScreenshot(42));
    await expect(waiting).resolves.toBe(false);
    await flushAsyncWork();

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(scheduleSave).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledWith({
      isCurrent: false,
      hydratedCount: 1,
      invalidRefCount: 0,
      staleRefCount: 0,
      failedCount: 0
    });
  });

  it('reports settled after load failures so pending requests do not stay suspended', async () => {
    const capture = createRestoredCapture();
    const onStart = vi.fn();
    const onChange = vi.fn();
    const onSettled = vi.fn();
    const scheduleSave = vi.fn().mockResolvedValue(undefined);

    scheduleRestoredVideoDraftScreenshotHydration({
      captures: [capture],
      screenshotCache: {
        load: vi.fn().mockRejectedValue(new Error('cache load failed')),
        removeMany: vi.fn()
      },
      isCurrent: () => true,
      onScreenshotHydrationStart: onStart,
      onScreenshotHydrationChange: onChange,
      onScreenshotHydrationSettled: onSettled,
      scheduleSave
    });

    await flushAsyncWork();

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(scheduleSave).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledWith({
      isCurrent: true,
      hydratedCount: 0,
      invalidRefCount: 0,
      staleRefCount: 0,
      failedCount: 1
    });
    expect(capture.screenshot).toBeUndefined();
    expect(capture.screenshotRef).toEqual(createScreenshotRef());
    const index = new VideoScreenshotPreparationCaptureIndex(() => [capture], {
      getTrackedIds: () => [],
      hasTracked: () => false,
      pruneTracked: vi.fn()
    });
    expect(index.listPending()).toEqual([]);
    const retry = vi.fn().mockResolvedValue(createScreenshot(42));
    scheduleRestoredVideoDraftScreenshotHydration({
      captures: [capture],
      screenshotCache: { load: retry, removeMany: vi.fn() },
      isCurrent: () => true,
      scheduleSave
    });
    await flushAsyncWork();
    expect(retry).toHaveBeenCalledWith(createScreenshotRef());
    expect(capture.screenshot?.id).toBe('shot-42');
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it('clears invalid screenshot refs, keeps screenshot intent, and schedules a draft save', async () => {
    const capture = createRestoredCapture();
    capture.screenshotRef = { ...createScreenshotRef(), key: 'invalid-ref' };
    const onChange = vi.fn();
    const onSettled = vi.fn();
    const scheduleSave = vi.fn().mockResolvedValue(undefined);
    const load = vi.fn();

    scheduleRestoredVideoDraftScreenshotHydration({
      captures: [capture],
      screenshotCache: {
        load,
        removeMany: vi.fn()
      },
      isCurrent: () => true,
      onScreenshotHydrationChange: onChange,
      onScreenshotHydrationSettled: onSettled,
      scheduleSave
    });

    await flushAsyncWork();

    expect(load).not.toHaveBeenCalled();
    expect(capture.screenshotRequested).toBe(true);
    expect(capture).not.toHaveProperty('screenshotRef');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith({
      isCurrent: true,
      hydratedCount: 0,
      invalidRefCount: 1,
      staleRefCount: 0,
      failedCount: 0
    });
  });
});
