/* @vitest-environment jsdom */
/* @vitest-environment-options {"url":"https://www.bilibili.com/video/BV1browser?p=2"} */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoSessionLifecycle } from '@content/video/sessionLifecycle';
import { watchVideoNavigation } from '@content/video/videoNavigationWatcher';

describe('VideoSessionLifecycle', () => {
  let video: HTMLVideoElement;
  const handlers = {
    onUrlChange: vi.fn(),
    onVideoElementChange: vi.fn()
  };

  beforeEach(() => {
    document.body.innerHTML = '<video></video>';
    video = document.querySelector('video') as HTMLVideoElement;
    vi.clearAllMocks();
  });

  it('retires an unfinished seek when the session is the only media observer', async () => {
    const { decoded, mediaLoad } = await import('@content/video/platforms/bilibiliMedia');
    Object.defineProperties(video, {
      currentSrc: { value: 'blob:seek' },
      readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA }
    });
    const lifecycle = new VideoSessionLifecycle(
      { doc: document, locateVideoElement: () => video },
      handlers
    );
    lifecycle.start();
    const previous = mediaLoad(video);
    video.dispatchEvent(new Event('seeking'));
    expect(decoded(video)).toBe(false);
    lifecycle.stop();
    video.dispatchEvent(new Event('seeked'));
    lifecycle.start();
    expect(mediaLoad(video)).not.toBe(previous);
    expect(decoded(video)).toBe(true);
    lifecycle.stop();
  });

  it('does not start interval polling', () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const lifecycle = new VideoSessionLifecycle(
      { doc: document, locateVideoElement: () => video },
      handlers
    );

    lifecycle.start();

    expect(setIntervalSpy).not.toHaveBeenCalled();
    lifecycle.stop();
  });

  it('notifies when media events change the current video element', () => {
    const lifecycle = new VideoSessionLifecycle(
      { doc: document, locateVideoElement: () => video },
      handlers
    );
    lifecycle.start();
    handlers.onVideoElementChange.mockClear();

    video.dispatchEvent(new Event('durationchange'));

    expect(handlers.onVideoElementChange).toHaveBeenCalledWith(video);
    lifecycle.stop();
  });

  it('refreshes on supported navigation events', () => {
    const lifecycle = new VideoSessionLifecycle(
      { doc: document, locateVideoElement: () => video, watchNavigation: watchVideoNavigation },
      handlers
    );
    lifecycle.start();

    document.dispatchEvent(new Event('yt-navigate-finish'));

    expect(handlers.onUrlChange).toHaveBeenCalled();
    lifecycle.stop();
  });
});
