import { describe, expect, it, vi } from 'vitest';
import { startVideoConfigWatcher } from '@content/video/videoPromptSettingsWatcher';
import { ChromeMessagingRepository } from '../../../../src/infrastructure/repositories/ChromeMessagingRepository';
import { ChromeOptionsRepository } from '../../../../src/infrastructure/repositories/ChromeOptionsRepository';
import { OptionsMutationClient } from '../../../../src/infrastructure/repositories/OptionsMutationClient';
import { ChromeVideoRepository } from '../../../../src/infrastructure/repositories/ChromeVideoRepository';
import { DEFAULT_OPTIONS } from '@shared/config';
import type { VideoOptions } from '@shared/types/options';
import { createTestPlatformHarness } from '../../../utils/platformTestHarness';

describe('video configuration ordering', () => {
  it('uses one Options read per registration through the real Video repository', async () => {
    const { storage, messaging } = createTestPlatformHarness();
    const reader = new ChromeOptionsRepository(storage);
    const optionsRepository = new OptionsMutationClient(reader, messaging);
    const videoRepository = new ChromeVideoRepository(
      optionsRepository,
      new ChromeMessagingRepository(messaging)
    );
    const read = vi.spyOn(reader, 'get');
    const apply = vi.fn();
    const stop = startVideoConfigWatcher(videoRepository, apply);
    await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce());
    stop();
    expect(read).toHaveBeenCalledOnce();

    const stopResumed = startVideoConfigWatcher(videoRepository, apply);
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    stopResumed();
    expect(read).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenLastCalledWith(DEFAULT_OPTIONS.video);
  });

  it('ignores late snapshots after pagehide and accepts the resumed subscription', () => {
    const listeners: Array<(config: VideoOptions) => void> = [];
    const off = vi.fn();
    const repo = {
      onConfigChange(callback: (config: VideoOptions) => void) {
        listeners.push(callback);
        return off;
      }
    };
    const apply = vi.fn();
    const stop = startVideoConfigWatcher(repo, apply);
    stop();
    stop();

    const stopResumed = startVideoConfigWatcher(repo, apply);
    const current = { ...DEFAULT_OPTIONS.video, controlBarScreenshot: false };
    listeners[1]?.(current);
    listeners[0]?.({ ...current, controlBarScreenshot: true });
    expect(apply).toHaveBeenCalledExactlyOnceWith(current);
    expect(off).toHaveBeenCalledOnce();
    stopResumed();
  });
});
