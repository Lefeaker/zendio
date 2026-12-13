import { createClipSaveFailure } from '@shared/types/clipResult';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChromeVideoRepository } from '../../../src/infrastructure/repositories/ChromeVideoRepository';
import { ChromeMessagingRepository } from '../../../src/infrastructure/repositories/ChromeMessagingRepository';
import type { MessagingService } from '../../../src/platform/interfaces/messaging';
import type { IMessagingRepository, Message, MessageHandler } from '@shared/repositories';
import type { IOptionsRepository } from '@shared/repositories/IOptionsRepository';
import type { VideoClipData } from '@shared/repositories/IVideoRepository';
import { DEFAULT_OPTIONS } from '@shared/config';

const patch = vi.fn(() => Promise.resolve(DEFAULT_OPTIONS));
const optionsRepo = {
  get: () => Promise.resolve(DEFAULT_OPTIONS),
  patch,
  replace: () => Promise.resolve(DEFAULT_OPTIONS),
  onChange: () => () => undefined
} satisfies IOptionsRepository;

class ThrowingMessagingRepository implements IMessagingRepository {
  constructor(private readonly failure: string | Error) {}

  send<T>(_message: Message): Promise<T> {
    return Promise.reject(this.failure);
  }

  onMessage(_handler: MessageHandler): () => void {
    return () => undefined;
  }
}

describe('ChromeVideoRepository', () => {
  let repo: ChromeVideoRepository;

  beforeEach(() => {
    patch.mockClear();
    repo = new ChromeVideoRepository(
      optionsRepo,
      new ThrowingMessagingRepository('string failure')
    );
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([45_000, 119_000])(
    'composes the real message repository while awaiting a %i ms save',
    async (delay) => {
      vi.useFakeTimers();
      let completed = false;
      const messaging: MessagingService = {
        send: <T>() =>
          new Promise<T>((resolve) =>
            setTimeout(() => {
              completed = true;
              resolve({ success: true, outcome: 'saved', filePath: 'Video/slow.md' } as T);
            }, delay)
          ),
        sendToTab: <T>() => Promise.resolve(undefined as T),
        addListener: () => () => undefined
      };
      const video = new ChromeVideoRepository(
        optionsRepo,
        new ChromeMessagingRepository(messaging)
      );
      const result = video.sendVideoClip({
        content: 'body',
        title: 'Slow save',
        url: 'https://example.com/video',
        videoUrl: 'https://example.com/video',
        timestamp: 1,
        platform: 'other'
      });
      const settled = vi.fn();
      void result.then(settled);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(settled).not.toHaveBeenCalled();
      expect(completed).toBe(false);
      await vi.advanceTimersByTimeAsync(delay - 30_001);
      await expect(result).resolves.toEqual({
        success: true,
        outcome: 'saved',
        filePath: 'Video/slow.md'
      });
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('keeps a missing save reply bounded and leaves ordinary messages at 30 seconds', async () => {
    vi.useFakeTimers();
    const send: MessagingService['send'] = () => new Promise(() => undefined);
    const messages = new ChromeMessagingRepository({
      send,
      sendToTab: send,
      addListener: () => () => undefined
    });
    const ordinary = expect(messages.send({ type: 'TEST_CONNECTION' })).rejects.toThrow(
      'Message timeout'
    );
    await vi.advanceTimersByTimeAsync(30_000);
    await ordinary;
    const video = new ChromeVideoRepository(optionsRepo, messages);
    const result = video.sendVideoClip({
      content: 'body',
      title: 'Slow save',
      url: 'https://example.com/video',
      videoUrl: 'https://example.com/video',
      timestamp: 1,
      platform: 'other'
    });
    const settled = vi.fn();
    void result.then(settled);
    await vi.advanceTimersByTimeAsync(149_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({
      success: false,
      outcome: 'unknown',
      failureCategory: 'timeout'
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('patches prompt position without a whole-record read/write cycle', async () => {
    await repo.savePromptPosition({ x: 12, y: 24 });
    expect(patch).toHaveBeenCalledWith({
      path: ['video', 'promptPosition'],
      value: { x: 12, y: 24 }
    });
  });

  it('patches control-bar preferences atomically', async () => {
    await repo.saveControlBarPreferences({
      autoPauseEnabled: false,
      captureScreenshotEnabled: true
    });
    expect(patch).toHaveBeenCalledWith([
      { path: ['video', 'controlBarAutoPause'], value: false },
      { path: ['video', 'controlBarScreenshot'], value: true }
    ]);
  });

  it('returns a stable code for non-Error messaging failures', async () => {
    const clip: VideoClipData = {
      title: 'Video clip',
      url: 'https://example.com/watch',
      videoUrl: 'https://example.com/watch',
      content: 'body',
      timestamp: 12,
      platform: 'other'
    };

    const result = await repo.sendVideoClip(clip);

    expect(result).toEqual(createClipSaveFailure('unknown', 'connection'));
    expect(JSON.stringify(result)).not.toContain('string failure');
  });
});
