/* @vitest-environment node */

import { describe, expect, it, vi } from 'vitest';
import {
  VideoSessionExporter,
  type BuildPayloadContext
} from '@content/video/videoSessionExporter';
import { serializeVideoScreenshotAttachments } from '@content/video/videoScreenshotExportAttachments';
import { DEFAULT_OPTIONS } from '@shared/config';
import { DEFAULT_SESSION_MESSAGES } from '@content/video/sessionMessages';
import { serializedAttachmentContentToBlob } from '@shared/attachments/clipAttachmentBinary';
import type { IVideoRepository, VideoClipData } from '@shared/repositories/IVideoRepository';
import type { VideoCaptureScreenshot, VideoTimestampCapture } from '@content/video/types';

function createScreenshot(
  id: string,
  content: string,
  capturedAt = 2_000_000_000_000
): VideoCaptureScreenshot {
  const blob = new Blob([content], { type: 'image/jpeg' });
  return {
    id,
    fileName: `${id}.jpg`,
    mimeType: 'image/jpeg',
    capturedAt,
    content: {
      kind: 'blob',
      blob,
      byteLength: blob.size
    }
  };
}

function createTimestampCapture(
  id: string,
  timeSec: number,
  overrides: Partial<VideoTimestampCapture> = {}
): VideoTimestampCapture {
  return {
    kind: 'timestamp',
    id,
    timeSec,
    url: `https://video.example/watch?t=${timeSec}`,
    comment: '',
    createdAt: timeSec,
    ...overrides
  };
}

function createRepository() {
  return {
    getVideoConfig: () => Promise.resolve(DEFAULT_OPTIONS.video),
    savePromptPosition: () => Promise.resolve(),
    saveControlBarPreferences: () => Promise.resolve(),
    getPromptPosition: () => Promise.resolve(null),
    onConfigChange: () => () => {},
    sendVideoClip: vi.fn((_clip: VideoClipData) => Promise.resolve({ success: true }))
  } satisfies IVideoRepository;
}

function readExportedClip(repository: ReturnType<typeof createRepository>): VideoClipData {
  const call = repository.sendVideoClip.mock.calls.at(-1);
  if (!call) throw new Error('expected sendVideoClip to be called');
  return call[0];
}

function exportInput(captures: VideoTimestampCapture[]): BuildPayloadContext {
  return {
    captures,
    videoTitle: 'Required screenshots',
    canonicalUrl: 'https://video.example/watch',
    videoUrl: '',
    platform: 'youtube',
    messages: DEFAULT_SESSION_MESSAGES,
    storageKey: null
  };
}

describe('VideoSessionExporter', () => {
  it('keeps Bilibili timestamps in part order and distinguishes identical seconds in one note', async () => {
    const url = 'https://www.bilibili.com/video/BV1xx411c7mD';
    const payload = await new VideoSessionExporter(createRepository()).buildPayload({
      ...exportInput([
        createTimestampCapture('demo', 5, { url: url + '?p=2&t=5', comment: 'Demo' }),
        createTimestampCapture('end', 38, { url: url + '?p=1&t=38', comment: 'End' }),
        createTimestampCapture('intro', 5, { url: url + '?p=1&t=5', comment: 'Intro' })
      ]),
      platform: 'bilibili',
      canonicalUrl: url + '?p=2'
    });
    expect(payload.markdown.split('\n').filter((line) => /^\d+\. /u.test(line))).toEqual([
      `1. [P1 0:05](${url}?p=1&t=5) Intro`,
      `2. [P1 0:38](${url}?p=1&t=38) End`,
      `3. [P2 0:05](${url}?p=2&t=5) Demo`
    ]);
  });
  it('includes pasted images in the screenshot preflight and keeps both attachment types', async () => {
    const screenshot = createScreenshot('shot', 'frame');
    const capture = createTimestampCapture('t', 3, { screenshot, screenshotRequested: true });
    const paste = {
      id: 'image',
      fileName: 'image.png',
      mimeType: 'image/png',
      content: { encoding: 'base64' as const, data: 'YQ==', byteLength: 1 }
    };
    const read = vi.spyOn(screenshot.content!.blob, 'arrayBuffer');
    const payload = { markdown: '# Mixed' };
    await expect(
      serializeVideoScreenshotAttachments(
        [capture],
        payload,
        Array.from({ length: 50 }, () => paste)
      )
    ).rejects.toMatchObject({
      result: { message: { key: 'saveFailureAttachmentCapacity' } }
    });
    expect(read).not.toHaveBeenCalled();
    const combined = await serializeVideoScreenshotAttachments([capture], payload, [paste]);
    expect(combined.map((file) => file.id)).toEqual(['shot', 'image']);
    expect(combined[1]).toEqual(paste);
  });

  it('rejects 50 one-MiB screenshots before encoding their over-budget Base64 payload', async () => {
    const blob = new Blob([new Uint8Array(1024 * 1024)], { type: 'image/jpeg' });
    const read = vi.spyOn(blob, 'arrayBuffer');
    const captures = Array.from({ length: 50 }, (_, index) =>
      createTimestampCapture(`c${index}`, index, {
        screenshotRequested: true,
        screenshot: {
          id: `s${index}`,
          fileName: `s${index}.jpg`,
          mimeType: 'image/jpeg',
          capturedAt: 1,
          content: { kind: 'blob', blob, byteLength: blob.size }
        }
      })
    );
    const repository = createRepository();
    const onPrepared = vi.fn();
    await expect(
      new VideoSessionExporter(repository).export({ ...exportInput(captures), onPrepared })
    ).rejects.toMatchObject({
      result: { failureCategory: 'validation', message: { key: 'saveFailureAttachmentCapacity' } }
    });
    expect(read).not.toHaveBeenCalled();
    expect(onPrepared).not.toHaveBeenCalled();
    expect(repository.sendVideoClip).not.toHaveBeenCalled();
  });

  it('bounds active encodings to one and preserves order and exact bytes', async () => {
    let active = 0,
      peak = 0;
    const captures = Array.from({ length: 8 }, (_, index) => {
      const blob = new Blob([`bytes-${index}`], { type: 'image/jpeg' });
      const original = blob.arrayBuffer.bind(blob);
      vi.spyOn(blob, 'arrayBuffer').mockImplementation(async () => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        const result = await original();
        active--;
        return result;
      });
      return createTimestampCapture(`c${index}`, index, {
        screenshotRequested: true,
        screenshot: {
          id: `s${index}`,
          fileName: `s${index}.jpg`,
          mimeType: 'image/jpeg',
          capturedAt: 1,
          content: { kind: 'blob', blob, byteLength: blob.size }
        }
      });
    });
    const repository = createRepository();
    await new VideoSessionExporter(repository).export(exportInput(captures));
    expect(peak).toBe(1);
    const attachments = readExportedClip(repository).attachments ?? [];
    expect(attachments.map((item) => item.id)).toEqual(captures.map((item) => item.screenshot?.id));
    for (const [index, attachment] of attachments.entries()) {
      if (!('content' in attachment)) throw new Error('Missing binary attachment');
      expect(Buffer.from(attachment.content.data, 'base64').toString()).toBe(`bytes-${index}`);
    }
  });

  it('does not start encoding a later screenshot after a required one fails', async () => {
    const first = createScreenshot('first', 'bad');
    const second = createScreenshot('second', 'good');
    if (!first.content || !second.content) throw new Error('Missing fixture blobs');
    vi.spyOn(first.content.blob, 'arrayBuffer').mockRejectedValue(new Error('unreadable'));
    const later = vi.spyOn(second.content.blob, 'arrayBuffer');
    const repository = createRepository();
    await expect(
      new VideoSessionExporter(repository).export(
        exportInput([
          createTimestampCapture('one', 1, { screenshotRequested: true, screenshot: first }),
          createTimestampCapture('two', 2, { screenshotRequested: true, screenshot: second })
        ])
      )
    ).rejects.toMatchObject({ result: { failureCategory: 'extraction' } });
    expect(later).not.toHaveBeenCalled();
    expect(repository.sendVideoClip).not.toHaveBeenCalled();
  });

  it('rejects a required screenshot encoding failure before preparation or dispatch', async () => {
    const repository = createRepository();
    const screenshot = createScreenshot('required', 'bytes');
    if (!screenshot.content) throw new Error('Missing blob fixture');
    vi.spyOn(screenshot.content.blob, 'arrayBuffer').mockRejectedValue(new Error('read failed'));
    const onPrepared = vi.fn();
    const input = {
      ...exportInput([createTimestampCapture('one', 1, { screenshotRequested: true, screenshot })]),
      onPrepared
    };
    const succeeded = await new VideoSessionExporter(repository).export(input).then(
      () => true,
      () => false
    );
    expect(succeeded).toBe(false);
    expect(onPrepared).not.toHaveBeenCalled();
    expect(repository.sendVideoClip).not.toHaveBeenCalled();
  });

  it('rejects 51 requested screenshots before reading any Blob', async () => {
    const repository = createRepository();
    const blob = new Blob(['image']);
    const read = vi.spyOn(blob, 'arrayBuffer');
    const captures = Array.from({ length: 51 }, (_, index) =>
      createTimestampCapture(`c${index}`, index, {
        screenshotRequested: true,
        screenshot: {
          id: `s${index}`,
          fileName: `s${index}.jpg`,
          mimeType: 'image/jpeg',
          capturedAt: 1,
          content: { kind: 'blob', blob, byteLength: blob.size }
        }
      })
    );
    const succeeded = await new VideoSessionExporter(repository).export(exportInput(captures)).then(
      () => true,
      () => false
    );
    expect(succeeded).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(repository.sendVideoClip).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'])(
    'awaits preparation %s before sending any payload',
    async (outcome) => {
      const repository = createRepository();
      let resolve = () => {};
      let reject = (_error: Error) => {};
      const gate = new Promise<void>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      const onPrepared = vi.fn(() => gate);
      const pending = new VideoSessionExporter(repository).export({
        captures: [],
        videoTitle: 'Prepared video',
        canonicalUrl: '',
        videoUrl: '',
        platform: 'youtube',
        messages: DEFAULT_SESSION_MESSAGES,
        storageKey: null,
        onPrepared
      });
      await vi.waitFor(() => expect(onPrepared).toHaveBeenCalledOnce());
      expect(repository.sendVideoClip).not.toHaveBeenCalled();
      if (outcome === 'reject') {
        const failed = expect(pending).rejects.toThrow('SESSION_DRAFT_SAVE_FAILED');
        reject(new Error('SESSION_DRAFT_SAVE_FAILED'));
        await failed;
        expect(repository.sendVideoClip).not.toHaveBeenCalled();
      } else {
        resolve();
        await pending;
        expect(repository.sendVideoClip).toHaveBeenCalledOnce();
      }
    }
  );

  it('rebuilds the same export from retained captures after reopening on a later day', async () => {
    vi.useFakeTimers();
    const startedAt = new Date(2026, 9, 15, 23, 59, 59).getTime();
    const repository = createRepository();
    const input: BuildPayloadContext = {
      captures: [
        createTimestampCapture('one', 42, {
          comment: 'Retained note',
          screenshotRequested: true,
          screenshot: createScreenshot('one', 'original bytes')
        })
      ],
      videoTitle: 'Retained title',
      canonicalUrl: 'https://video.example/watch',
      videoUrl: 'https://video.example/watch',
      platform: 'youtube',
      messages: DEFAULT_SESSION_MESSAGES,
      storageKey: null,
      operationId: 'op_reopened1',
      exportStartedAt: startedAt
    };
    try {
      vi.setSystemTime(startedAt);
      await new VideoSessionExporter(repository).export(input);
      const first = readExportedClip(repository);
      vi.setSystemTime(startedAt + 86_400_000);
      await new VideoSessionExporter(repository).export(input);
      expect(readExportedClip(repository)).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it('continues the same prepared Markdown, bytes, timestamp and operation ID without rebuilding', async () => {
    const repository = createRepository();
    const exporter = new VideoSessionExporter(repository);
    const capture = createTimestampCapture('one', 42, {
      comment: 'Frozen note',
      screenshotRequested: true,
      screenshot: createScreenshot('one', 'aaa')
    });
    let prepared: VideoClipData | undefined;
    await exporter.export({
      captures: [capture],
      videoTitle: 'Frozen title',
      canonicalUrl: 'https://video.example/watch',
      videoUrl: 'https://video.example/watch',
      platform: 'youtube',
      messages: DEFAULT_SESSION_MESSAGES,
      storageKey: null,
      operationId: 'op_frozen1',
      exportStartedAt: 1_792_089_599_000,
      onPrepared: (payload) => {
        prepared = payload;
      }
    });
    if (!prepared) throw new Error('Prepared payload was not exposed');
    const first = prepared;
    expect(first.exportStartedAt).toBe(1_792_089_599_000);
    const rebuild = vi.spyOn(exporter, 'buildPayload');
    capture.comment = 'Newer live edit';
    capture.screenshot = createScreenshot('one', 'bbb');
    const progress = {
      operationId: 'op_frozen1',
      planId: 'a'.repeat(64),
      total: 1,
      phase: 'note' as const,
      storageTarget: 'downloads' as const,
      confirmed: [{ id: 'one', outputPath: 'one.jpg' }]
    };
    await exporter.sendPrepared(first, progress);
    expect(rebuild).not.toHaveBeenCalled();
    const resumed = readExportedClip(repository);
    expect(resumed).toEqual({ ...first, attachmentProgress: progress });
    expect(resumed.content).toContain('Frozen note');
    expect(resumed.content).not.toContain('Newer live edit');
    expect(resumed.attachments).toEqual(first.attachments);
  });
  it('freezes capture text while screenshot serialization is awaiting bytes', async () => {
    const repository = createRepository();
    const exporter = new VideoSessionExporter(repository);
    const screenshot = createScreenshot('frozen', 'image');
    if (!screenshot.content) throw new Error('Screenshot content missing');
    let release!: (bytes: ArrayBuffer) => void;
    vi.spyOn(screenshot.content.blob, 'arrayBuffer').mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          release = resolve;
        })
    );
    const capture = createTimestampCapture('frozen', 42, {
      comment: 'Original note',
      screenshotRequested: true,
      screenshot
    });
    const pending = exporter.export({
      captures: [capture],
      videoTitle: 'Frozen title',
      canonicalUrl: 'https://video.example/watch',
      videoUrl: 'https://video.example/watch',
      platform: 'youtube',
      messages: DEFAULT_SESSION_MESSAGES,
      storageKey: null
    });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    capture.comment = 'Newer live note';
    release(new TextEncoder().encode('image').buffer);
    await pending;
    expect(readExportedClip(repository).content).toContain('Original note');
    expect(readExportedClip(repository).content).not.toContain('Newer live note');
  });

  it('exports live screenshot captures through the binary attachment flow', async () => {
    const repository = createRepository();
    const exporter = new VideoSessionExporter(repository);

    await exporter.export({
      captures: [
        createTimestampCapture('timestamp-live', 42, {
          screenshotRequested: true,
          screenshot: createScreenshot('shot-live', 'frame-live')
        })
      ],
      videoTitle: 'Video Title',
      canonicalUrl: 'https://video.example/watch?v=live',
      videoUrl: 'https://video.example/watch?v=live',
      platform: 'bilibili',
      messages: DEFAULT_SESSION_MESSAGES,
      storageKey: 'video:test'
    });

    const exportedClip = readExportedClip(repository);
    expect(exportedClip.timestampCount).toBe(1);
    expect(exportedClip.attachments).toHaveLength(1);
    expect(exportedClip.content).toContain('![Screenshot](aiob-attachment:shot-live)');
    expect(exportedClip.attachments?.[0]).toMatchObject({
      id: 'shot-live',
      fileName: 'shot-live.jpg',
      mimeType: 'image/jpeg'
    });
    expect(exportedClip.attachments?.[0]).not.toHaveProperty('dataUrl');

    const attachment = exportedClip.attachments?.[0];
    if (!attachment || !('content' in attachment)) {
      throw new Error('expected binary screenshot attachment');
    }

    const restoredBlob = serializedAttachmentContentToBlob(
      {
        kind: 'base64',
        binary: attachment.content
      },
      attachment.mimeType
    );
    await expect(restoredBlob.text()).resolves.toBe('frame-live');
  });

  it('exports Firefox-safe dataUrl screenshots through the existing attachment flow', async () => {
    const repository = createRepository();
    const exporter = new VideoSessionExporter(repository);

    await exporter.export({
      captures: [
        createTimestampCapture('timestamp-firefox', 7, {
          screenshotRequested: true,
          screenshot: {
            id: 'shot-firefox',
            fileName: 'shot-firefox.jpg',
            mimeType: 'image/jpeg',
            capturedAt: 2_000_000_000_001,
            dataUrl: 'data:image/jpeg;base64,ZmlyZWZveA=='
          }
        })
      ],
      videoTitle: 'Firefox Video',
      canonicalUrl: 'https://video.example/watch?v=firefox',
      videoUrl: 'https://video.example/watch?v=firefox',
      platform: 'youtube',
      messages: DEFAULT_SESSION_MESSAGES,
      storageKey: 'video:firefox'
    });

    const exportedClip = readExportedClip(repository);
    expect(exportedClip.content).toContain('![Screenshot](aiob-attachment:shot-firefox)');
    expect(exportedClip.attachments).toEqual([
      {
        id: 'shot-firefox',
        fileName: 'shot-firefox.jpg',
        mimeType: 'image/jpeg',
        dataUrl: 'data:image/jpeg;base64,ZmlyZWZveA=='
      }
    ]);
  });

  it('rejects a mixed snapshot when any requested screenshot is missing', async () => {
    const repository = createRepository();
    const exporter = new VideoSessionExporter(repository);

    await expect(
      exporter.export({
        captures: [
          createTimestampCapture('timestamp-missing', 12, {
            screenshotRequested: true
          }),
          createTimestampCapture('timestamp-live', 42, {
            screenshotRequested: true,
            screenshot: createScreenshot('shot-live', 'frame-live')
          })
        ],
        videoTitle: 'Video Title',
        canonicalUrl: 'https://video.example/watch?v=mixed',
        videoUrl: 'https://video.example/watch?v=mixed',
        platform: 'bilibili',
        messages: DEFAULT_SESSION_MESSAGES,
        storageKey: 'video:test'
      })
    ).rejects.toMatchObject({ result: { outcome: 'failed', failureCategory: 'extraction' } });

    expect(repository.sendVideoClip).not.toHaveBeenCalled();
  });
});
