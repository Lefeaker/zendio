import { describe, expect, it, vi } from 'vitest';
import { startVideoConfigWatcher } from '../../../../src/content/video/videoPromptSettingsWatcher';
import { DEFAULT_OPTIONS } from '../../../../src/shared/config';
import type { VideoOptions } from '../../../../src/shared/types/options';

const enabled = { ...DEFAULT_OPTIONS.video, controlBarScreenshot: true };
const disabled = { ...DEFAULT_OPTIONS.video, controlBarScreenshot: false };
function fixture() {
  let resolve: (value: VideoOptions) => void = () => {
    throw new Error('Not initialized');
  };
  let reject: (error: Error) => void = () => {
    throw new Error('Not initialized');
  };
  const pending = new Promise<VideoOptions>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  let notify: (value: VideoOptions) => void = () => undefined;
  const off = vi.fn();
  const repo = {
    getVideoConfig: () => pending,
    onConfigChange: (callback: typeof notify) => {
      notify = callback;
      return off;
    }
  };
  const apply = vi.fn();
  return { repo, apply, off, resolve, reject, notify: (value: VideoOptions) => notify(value) };
}
async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('video configuration ordering', () => {
  it.each(['resolve', 'reject'])(
    'does not replace a newer notification when initial read %s',
    async (outcome) => {
      const f = fixture();
      const stop = startVideoConfigWatcher(f.repo, f.apply);
      f.notify(disabled);
      if (outcome === 'resolve') f.resolve(enabled);
      else f.reject(new Error('old read failed'));
      await settle();
      stop();
      expect(f.apply).toHaveBeenCalledExactlyOnceWith(disabled);
    }
  );

  it('ignores pending initialization and queued notifications after stop', async () => {
    const f = fixture();
    const stop = startVideoConfigWatcher(f.repo, f.apply);
    stop();
    f.resolve(enabled);
    f.notify(disabled);
    await settle();
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.off).toHaveBeenCalledOnce();
  });

  it('observes a change emitted while initial configuration is requested', async () => {
    const f = fixture();
    f.repo.getVideoConfig = () => {
      f.notify(disabled);
      return Promise.resolve(enabled);
    };
    const stop = startVideoConfigWatcher(f.repo, f.apply);
    await settle();
    stop();
    expect(f.apply).toHaveBeenCalledExactlyOnceWith(disabled);
  });

  it.each(['resolve', 'reject'])(
    'applies initial %s when no newer notification exists',
    async (outcome) => {
      const f = fixture();
      const stop = startVideoConfigWatcher(f.repo, f.apply);
      if (outcome === 'resolve') f.resolve(enabled);
      else f.reject(new Error('read failed'));
      await settle();
      stop();
      expect(f.apply).toHaveBeenCalledExactlyOnceWith(outcome === 'resolve' ? enabled : undefined);
    }
  );
});
