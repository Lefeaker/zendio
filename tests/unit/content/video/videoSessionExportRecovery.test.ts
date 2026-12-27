/* @vitest-environment node */
import { describe, expect, it, vi } from 'vitest';
import {
  canContinueVideoExport,
  prepareVideoRecoveryCaptures,
  videoExportSnapshotId
} from '@content/video/videoSessionExportRecovery';
import { VideoSessionState } from '@content/video/sessionState';
import { DEFAULT_HIGHLIGHT_THEME } from '@content/video/fragmentHighlighter';
import type { VideoCaptureScreenshot, VideoTimestampCapture } from '@content/video/types';
import type { VideoScreenshotCacheRef } from '../../../../src/shared/videoScreenshotCache/types';
import type { VideoScreenshotCacheRepository } from '../../../../src/shared/videoScreenshotCache/contracts';
import type { ExportDestinationMetadata } from '@shared/exportDestination';

function recoveryContext() {
  const state = new VideoSessionState(DEFAULT_HIGHLIGHT_THEME);
  const ref: VideoScreenshotCacheRef = {
    schemaVersion: 1,
    key: 'aiob.videoScreenshotCache.v1.page.capture.shot',
    pageKey: 'page',
    captureId: 'capture',
    id: 'shot',
    fileName: 'shot.jpg',
    mimeType: 'image/jpeg',
    byteLength: 3,
    capturedAt: 1,
    expiresAt: Date.now() + 60_000
  };
  const capture: VideoTimestampCapture = {
    kind: 'timestamp',
    id: 'capture',
    timeSec: 42,
    url: 'https://example.com/video?t=42',
    comment: 'Retained note',
    createdAt: 1,
    screenshotRequested: true,
    screenshotRef: ref
  };
  state.captures = [capture];
  const screenshot: VideoCaptureScreenshot = {
    id: 'shot',
    fileName: 'shot.jpg',
    mimeType: 'image/jpeg',
    capturedAt: 1,
    content: { kind: 'blob', blob: new Blob(['aaa'], { type: 'image/jpeg' }), byteLength: 3 }
  };
  const cache = {
    save: vi.fn(),
    load: vi.fn<VideoScreenshotCacheRepository['load']>().mockResolvedValue(screenshot),
    remove: vi.fn(),
    removeMany: vi.fn(),
    pruneExpired: vi.fn(),
    pruneToLimits: vi.fn()
  } satisfies VideoScreenshotCacheRepository;
  const context = { state, dependencies: { screenshotCacheRepository: cache } };
  state.exportAttempt = {
    operationId: 'op_rebuild1',
    snapshotId: videoExportSnapshotId(context),
    outcome: 'unknown',
    startedAt: 1,
    rebuild: 'video-v1',
    attachmentProgress: {
      operationId: 'op_rebuild1',
      planId: 'a'.repeat(64),
      total: 1,
      storageTarget: 'downloads',
      phase: 'attachments',
      confirmed: []
    }
  };
  return { context, cache, screenshot, ref, capture };
}

describe('Video reopened export preparation', () => {
  it('keeps a preview cache fill out of the snapshot while protecting comments and requested attachments', () => {
    const { context, capture, ref } = recoveryContext();
    context.state.exportAttempt = undefined;
    delete capture.screenshotRequested;
    delete capture.screenshotRef;
    const preview = videoExportSnapshotId(context);
    capture.screenshotRef = ref;
    expect(videoExportSnapshotId(context)).toBe(preview);
    capture.screenshotRequested = true;
    const withFrame = videoExportSnapshotId(context);
    expect(withFrame).not.toBe(preview);
    capture.screenshotRef = {
      ...ref,
      key: 'aiob.videoScreenshotCache.v1.page.capture.next',
      id: 'next'
    };
    expect(videoExportSnapshotId(context)).not.toBe(withFrame);
    capture.screenshotRef = ref;
    capture.comment = 'edited during export';
    expect(videoExportSnapshotId(context)).not.toBe(withFrame);
  });

  it('loads original cache bytes on a copy while initial screenshot hydration is still pending', async () => {
    const { context, cache, screenshot, ref } = recoveryContext();
    let resolve!: (value: VideoCaptureScreenshot) => void;
    vi.mocked(cache.load).mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const preparing = prepareVideoRecoveryCaptures(context);
    expect(cache.load).toHaveBeenCalledWith(ref);
    expect(canContinueVideoExport(context)).toBe(true);
    resolve(screenshot);
    const captures = await preparing;
    expect(captures[0]).toMatchObject({ screenshot });
    expect(context.state.captures[0]).not.toHaveProperty('screenshot');
    expect(context.state.exportAttempt?.attachmentProgress?.blocked).toBeUndefined();
  });

  it('retains the original refs and confirmations after a cache miss and allows a later explicit retry', async () => {
    const { context, cache, screenshot, ref } = recoveryContext();
    vi.mocked(cache.load).mockResolvedValueOnce(null);
    await expect(prepareVideoRecoveryCaptures(context)).rejects.toThrow(
      'CLIP_EXPORT_SNAPSHOT_UNAVAILABLE'
    );
    expect(context.state.captures[0]).toMatchObject({ screenshotRef: ref });
    expect(context.state.exportAttempt?.attachmentProgress?.blocked).toBeUndefined();
    await expect(prepareVideoRecoveryCaptures(context)).resolves.toMatchObject([{ screenshot }]);
  });

  it.each(['legacy', 'edit', 'destination', 'retention'])(
    'does not offer reconstruction for %s content',
    (change) => {
      const { context, capture } = recoveryContext();
      if (!context.state.exportAttempt) throw new Error('Attempt missing');
      if (change === 'legacy') delete context.state.exportAttempt.rebuild;
      if (change === 'edit') capture.comment = 'Newer note';
      if (change === 'retention') context.state.captures = [];
      const targetContext =
        change === 'destination'
          ? {
              ...context,
              getExportDestinationMetadata: (): ExportDestinationMetadata => ({ kind: 'downloads' })
            }
          : context;
      expect(canContinueVideoExport(targetContext)).toBe(false);
    }
  );

  it('rejects a live edit arriving while the original cache read is pending', async () => {
    const { context, cache, screenshot, capture } = recoveryContext();
    vi.mocked(cache.load).mockImplementation(() => {
      capture.comment = 'New edit during recovery';
      return Promise.resolve(screenshot);
    });
    await expect(prepareVideoRecoveryCaptures(context)).rejects.toThrow(
      'CLIP_EXPORT_SNAPSHOT_UNAVAILABLE'
    );
    expect(context.state.captures[0]?.comment).toBe('New edit during recovery');
  });
});

it('does not require a removed frame to resume an export of the remaining notebook', async () => {
  const { context, cache } = recoveryContext();
  const { videoNotebookSource, planVideoNotebook } =
    await import('@content/video/videoNotebookBody');
  const { DEFAULT_SESSION_MESSAGES } = await import('@content/video/sessionMessages');
  const { state } = context;
  const { body } = videoNotebookSource(state, DEFAULT_SESSION_MESSAGES);
  state.notebookBase = body;
  state.notebook = 'Text without a frame';
  if (!state.exportAttempt) throw new Error('Missing attempt');
  state.exportAttempt.snapshotId = videoExportSnapshotId(context);
  expect(
    planVideoNotebook(state.captures, DEFAULT_SESSION_MESSAGES, '', '', state)
      .requestedScreenshotCaptures
  ).toHaveLength(0);
  await expect(prepareVideoRecoveryCaptures(context)).resolves.toHaveLength(1);
  expect(cache.load).not.toHaveBeenCalled();
});

it.each([true, false])(
  'resumes only B after preview hydration misses removed A, preserveRefs=%s',
  async (preserveRefs) => {
    const { context, cache, capture, screenshot } = recoveryContext();
    const { videoNotebookSource, planVideoNotebook } =
      await import('@content/video/videoNotebookBody');
    const { DEFAULT_SESSION_MESSAGES } = await import('@content/video/sessionMessages');
    const { scheduleRestoredVideoDraftScreenshotHydration } =
      await import('@content/video/videoSessionDraftScreenshotHydration');
    const { state } = context;
    if (!capture.screenshotRef || !state.exportAttempt) throw new Error('Missing snapshot fixture');
    const b: VideoTimestampCapture = {
      ...capture,
      id: 'capB',
      timeSec: 43,
      url: 'https://example.com/video?t=43',
      screenshotRef: {
        ...capture.screenshotRef,
        key: 'aiob.videoScreenshotCache.v1.page.capB.shotB',
        captureId: 'capB',
        id: 'shotB'
      }
    };
    state.captures.push(b);
    const { body } = videoNotebookSource(state, DEFAULT_SESSION_MESSAGES);
    state.notebookBase = body;
    state.notebook = body.replace('\n\t![Screenshot](zendio-frame:capture)', '');
    state.exportAttempt.snapshotId = videoExportSnapshotId(context);
    const requested = planVideoNotebook(
      state.captures,
      DEFAULT_SESSION_MESSAGES,
      '',
      '',
      state
    ).requestedScreenshotCaptures;
    expect(requested.map((x) => x.id)).toEqual(['capB']);
    expect(canContinueVideoExport(context)).toBe(true);
    cache.load.mockImplementation((ref) =>
      Promise.resolve(ref.captureId === 'capture' ? null : { ...screenshot, id: 'shotB' })
    );
    const save = vi.fn(() => Promise.resolve());
    const result = await new Promise((done) =>
      scheduleRestoredVideoDraftScreenshotHydration({
        preserveRefs,
        captures: state.captures,
        screenshotCache: cache,
        isCurrent: () => true,
        scheduleSave: save,
        onScreenshotHydrationSettled: done
      })
    );
    expect(result).toMatchObject({ hydratedCount: 1, staleRefCount: 1 });
    expect(save).toHaveBeenCalledTimes(preserveRefs ? 0 : 1);
    expect(b.screenshot?.id).toBe('shotB');
    expect(canContinueVideoExport(context)).toBe(true);
    await expect(prepareVideoRecoveryCaptures(context)).resolves.toHaveLength(2);
    delete b.screenshotRef;
    expect(canContinueVideoExport(context)).toBe(false);
  }
);

it('keeps the original reference but refuses to continue after a confirmed required cache miss', async () => {
  const { context, cache, ref, capture } = recoveryContext();
  const { scheduleRestoredVideoDraftScreenshotHydration } =
    await import('@content/video/videoSessionDraftScreenshotHydration');
  cache.load.mockResolvedValue(null);
  await new Promise((done) =>
    scheduleRestoredVideoDraftScreenshotHydration({
      captures: context.state.captures,
      screenshotCache: cache,
      isCurrent: () => true,
      preserveRefs: true,
      scheduleSave: () => Promise.resolve(),
      onScreenshotHydrationSettled: done
    })
  );
  expect(capture.screenshotRef).toEqual(ref);
  expect(canContinueVideoExport(context)).toBe(false);
});
