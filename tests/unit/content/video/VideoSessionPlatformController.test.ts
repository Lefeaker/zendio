/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoSessionPlatformController } from '@content/video/sessionPlatformController';
import { VideoSessionState } from '@content/video/sessionState';
import type { DocumentMutationHubApi } from '@content/runtime/documentMutationTypes';

function createController() {
  const state = new VideoSessionState('gradient');
  const restoreHighlight = vi.fn(() => undefined);
  const dispose = vi.fn();
  const adapter = {
    platform: 'bilibili',
    shouldActivate: vi.fn(() => true),
    resolveSelection: vi.fn(() => null),
    findTextRange: vi.fn(() => null),
    highlight: vi.fn(() => undefined),
    restoreHighlight,
    buildTimestampUrl: vi.fn(() => null),
    formatVideoTitle: vi.fn(
      (rawTitle: string) => rawTitle.replace(/_+哔哩哔哩.*/i, '').trim() || null
    ),
    dispose
  };
  const onAdapterChange = vi.fn();
  const ensureCaptureHighlight = vi.fn();
  const loadStoredCaptureData = vi.fn(() => Promise.resolve(undefined));
  const detectVideoIdentity = vi.fn(() => ({
    platform: 'bilibili' as const,
    videoId: 'BV1xx411c7mD',
    canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
    storageKey: 'video:test'
  }));
  const createVideoPlatformAdapter = vi.fn(() => adapter as never);
  const documentMutationHub: DocumentMutationHubApi = { subscribe: vi.fn(() => vi.fn()) };
  const createPlatformContext = vi.fn(() => ({
    doc: document,
    documentMutationHub,
    highlightSelection: vi.fn(),
    decorateHighlight: vi.fn(),
    scheduleFragmentHighlightRestore: vi.fn(),
    getElementByIdDeep: vi.fn(() => null),
    querySelectorDeep: vi.fn(() => null),
    createScopedMutationObserver: vi.fn(() => null),
    observeWithFragmentObserver: vi.fn(),
    registerShadowSelectionBridge: vi.fn(),
    unregisterShadowSelectionBridge: vi.fn(),
    ensureHighlightStyles: vi.fn()
  }));

  const controller = new VideoSessionPlatformController({
    doc: document,
    storage: { get: vi.fn() },
    state,
    createPlatformContext,
    onAdapterChange,
    ensureCaptureHighlight,
    detectVideoIdentity: detectVideoIdentity as never,
    createVideoPlatformAdapter: createVideoPlatformAdapter as never,
    loadStoredCaptureData
  });

  return {
    controller,
    state,
    adapter,
    ensureCaptureHighlight,
    onAdapterChange,
    loadStoredCaptureData,
    detectVideoIdentity,
    dispose,
    documentMutationHub,
    createPlatformContext,
    createVideoPlatformAdapter
  };
}

describe('VideoSessionPlatformController', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<h1>Video Title</h1>';
    document.title = 'Video Title___哔哩哔哩_bilibili';
    vi.clearAllMocks();
  });

  it('refreshes a title that arrives after the video session starts', async () => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<video></video>';
    document.title = '';
    const setup = createController();
    await setup.controller.refreshContext();
    expect(setup.state.videoTitle).toBe('');

    document.body.insertAdjacentHTML(
      'afterbegin',
      '<h1 class="video-title">Actual video title</h1>'
    );
    setup.controller.updateVideoContext();

    expect(setup.state.videoTitle).toBe('Actual video title');
  });

  it('refreshes metadata for the same video without restoring captures again', async () => {
    const setup = createController();
    await setup.controller.refreshContext();
    document.body.innerHTML = '<h1>Updated video title</h1>';

    await setup.controller.refreshContext();

    expect(setup.state.videoTitle).toBe('Updated video title');
    expect(setup.loadStoredCaptureData).toHaveBeenCalledTimes(1);
  });

  it('retains the available page title when stored capture loading fails', async () => {
    const setup = createController();
    setup.loadStoredCaptureData.mockRejectedValueOnce(new Error('capture storage unavailable'));

    await setup.controller.refreshContext();

    expect(setup.state.videoTitle).toBe('Video Title');
  });

  it('retains a temporarily missing title only for the same video', async () => {
    const setup = createController();
    await setup.controller.refreshContext();
    document.head.innerHTML = '';
    document.body.innerHTML = '<video></video>';
    setup.controller.updateVideoContext();
    expect(setup.state.videoTitle).toBe('Video Title');

    setup.detectVideoIdentity.mockReturnValueOnce({
      platform: 'bilibili',
      videoId: 'BV1changed',
      canonicalUrl: 'https://www.bilibili.com/video/BV1changed',
      storageKey: 'video:changed'
    });
    expect(setup.controller.updateVideoContext()).toBe(false);
    expect(setup.state.storageKey).toBe('video:test');
    expect(setup.state.videoTitle).toBe('Video Title');
    setup.detectVideoIdentity.mockReturnValueOnce({
      platform: 'bilibili',
      videoId: 'BV1changed',
      canonicalUrl: 'https://www.bilibili.com/video/BV1changed',
      storageKey: 'video:changed'
    });
    await setup.controller.refreshContext();
    expect(setup.state.videoTitle).toBe('');
  });

  it('handles storage-key missing, unchanged, and changed branches during refresh', async () => {
    const setup = createController();

    setup.detectVideoIdentity.mockReturnValueOnce({
      platform: 'bilibili',
      videoId: null,
      canonicalUrl: document.location.href,
      storageKey: null
    } as never);
    setup.state.captures = [
      {
        kind: 'timestamp',
        id: 'timestamp-1',
        timeSec: 1,
        comment: '',
        url: 'https://video.example/watch?t=1',
        createdAt: 1
      }
    ];

    await expect(setup.controller.refreshContext()).resolves.toEqual({
      hintState: 'noVideo',
      shouldScheduleFragmentRestore: false,
      restoreSource: 'none'
    });
    expect(setup.state.captures).toEqual([]);

    setup.state.storageKey = 'video:test';
    setup.state.captures = [
      {
        kind: 'timestamp',
        id: 'timestamp-2',
        timeSec: 2,
        comment: '',
        url: 'https://video.example/watch?t=2',
        createdAt: 2
      }
    ];
    setup.detectVideoIdentity.mockReturnValueOnce({
      platform: 'bilibili',
      videoId: 'BV1xx411c7mD',
      canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
      storageKey: 'video:test'
    });

    await expect(setup.controller.refreshContext()).resolves.toEqual({
      hintState: 'ready',
      shouldScheduleFragmentRestore: false,
      restoreSource: 'none'
    });
    expect(setup.loadStoredCaptureData).not.toHaveBeenCalled();

    setup.state.storageKey = 'previous:key';
    setup.detectVideoIdentity.mockReturnValueOnce({
      platform: 'bilibili',
      videoId: 'BV1changed',
      canonicalUrl: 'https://www.bilibili.com/video/BV1changed',
      storageKey: 'video:changed'
    });
    setup.loadStoredCaptureData.mockResolvedValueOnce({
      title: 'Restored Title',
      url: 'https://www.bilibili.com/video/BV1changed',
      entries: [
        {
          kind: 'fragment',
          id: 'fragment-1',
          comment: '',
          selectedText: 'Alpha fragment',
          selectedHtml: '<p>Alpha fragment</p>',
          fragmentUrl: 'https://www.bilibili.com/video/BV1changed#:~:text=Alpha',
          createdAt: 3
        }
      ],
      updatedAt: Date.now(),
      migration: {
        legacyKey: 'bili:BV1changed',
        rawDigest: 'a'.repeat(64),
        canonicalDigest: 'b'.repeat(64),
        canonicalLegacy: { entries: [], updatedAt: Date.now() }
      }
    } as never);
    setup.adapter.restoreHighlight.mockReturnValueOnce('fragment-wrapper' as never);

    await expect(setup.controller.refreshContext()).resolves.toEqual({
      hintState: 'ready',
      shouldScheduleFragmentRestore: true,
      restoreSource: 'legacy'
    });
    expect(setup.state.videoTitle).toBe('Restored Title');
    expect(setup.state.canonicalUrl).toBe('https://www.bilibili.com/video/BV1changed');
    expect(setup.ensureCaptureHighlight).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'fragment-1' })
    );
  });

  it('falls back to a URL-based timestamp when the platform adapter cannot build one', async () => {
    const setup = createController();
    await setup.controller.refreshContext();

    expect(setup.controller.buildTimestampUrl(135)).toBe(
      'https://www.bilibili.com/video/BV1xx411c7mD?t=135'
    );
    expect(
      VideoSessionPlatformController.buildFallbackTimestampUrl(9, {
        canonicalUrl: '',
        currentUrl: 'not-a-url',
        videoId: null
      })
    ).toBeNull();
  });

  it('disposes a superseded adapter before creating the replacement with the shared hub', () => {
    const setup = createController();
    const previousDispose = vi.fn();
    setup.state.platform = 'bilibili';
    setup.state.platformAdapter = {
      ...setup.adapter,
      platform: 'youtube',
      dispose: previousDispose
    } as never;

    setup.controller.syncPlatformAdapter();

    expect(previousDispose).toHaveBeenCalledTimes(1);
    expect(setup.createVideoPlatformAdapter).toHaveBeenCalledWith(
      'bilibili',
      expect.objectContaining({ documentMutationHub: setup.documentMutationHub })
    );
  });

  it('uses heading, og:title, and formatted document title in fallback order', async () => {
    const setup = createController();
    await setup.controller.refreshContext();

    expect(setup.controller.extractVideoTitle()).toBe('Video Title');

    document.body.innerHTML = '';
    const meta = document.createElement('meta');
    meta.setAttribute('property', 'og:title');
    meta.setAttribute('content', 'OG Video Title');
    document.head.appendChild(meta);
    expect(setup.controller.extractVideoTitle()).toBe('OG Video Title');

    meta.remove();
    document.title = 'Formatted Title___哔哩哔哩_bilibili';
    expect(setup.controller.extractVideoTitle()).toBe('Formatted Title');
  });
});
