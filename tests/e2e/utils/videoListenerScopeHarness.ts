import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page } from '@playwright/test';
import { SESSION_DRAFT_STORAGE_PREFIX, SESSION_DRAFT_INDEX_KEY } from './extensionOptions';
import { selectFixtureText } from './contentRuntime';
import {
  BILIBILI_MAIN_COMMENT_TEXT,
  BILIBILI_REPLY_COMMENT_TEXT,
  buildBilibiliCommentsShadowFixture
} from '../fixtures/bilibili-comments-shadow';
export { BILIBILI_MAIN_COMMENT_TEXT, BILIBILI_REPLY_COMMENT_TEXT };
import {
  VIDEO_SCREENSHOT_CACHE_LEGACY_STORAGE_INDEX_KEY,
  VIDEO_SCREENSHOT_CACHE_LEGACY_STORAGE_KEY_PREFIX,
  clearVideoScreenshotCacheIndexedDb,
  readVideoScreenshotCacheIndexedDbSummary
} from './videoScreenshotCacheIndexedDb';
import { readVideoControlBarGeometry } from '../../utils/videoControlBarGeometry';

export const YOUTUBE_URL = 'https://www.youtube.com/watch?v=browserListenerScope';
export const YOUTUBE_PAUSED_URL = 'https://www.youtube.com/watch?v=browserListenerScopePaused';
export const BILIBILI_URL = 'https://www.bilibili.com/video/BV1browser/';
export type VideoPromptDebugCounters = {
  evaluateCount: number;
  controlButtonSyncCount: number;
  floatingPromptMountCount: number;
};

export type HostShortcutCounters = {
  keydown: number;
  l: number;
  m: number;
  space: number;
};

export type VideoPlaybackCounters = {
  pause: number;
  play: number;
  playEvent: number;
  paused: boolean;
};

export type VideoScreenshotProbeState = {
  currentTimeWrites: number;
  drawImageCalls: number;
  toBlobCalls: number;
  toDataUrlCalls: number;
  pendingBlobCallbacks: number;
};

export type VideoDraftEntry = {
  key: string;
  pageUrl: string | null;
  captureCount: number;
  requestedScreenshotCount: number;
  screenshotRefCount: number;
  containsInlineScreenshotPayload: boolean;
};

export type VideoStorageSummary = {
  drafts: VideoDraftEntry[];
  cacheEntryCount: number;
  cacheIndexEntryCount: number;
  cacheKeys: string[];
  legacyStorageCacheEntryCount: number;
};

export type StartVideoModeResponse = {
  success: boolean;
  alreadyActive?: boolean;
};

export type DelayedVideoStorageWriteController = {
  readDelayedWriteCount: () => number;
  release: () => void;
};

declare global {
  interface Window {
    __videoPlaybackCounters?: VideoPlaybackCounters;
  }
  // eslint-disable-next-line no-var
  var __delayedVideoCaptureStorageWritesForTests: DelayedVideoStorageWriteController | undefined;
}

export async function readPromptCounters(
  extensionPage: Page,
  tabId: number
): Promise<VideoPromptDebugCounters> {
  const results = await extensionPage.evaluate(async (targetTabId) => {
    return await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        const utils = (
          globalThis as typeof globalThis & {
            __aiobVideoPromptTestUtils?: {
              getDebugCountersForTests?: () => VideoPromptDebugCounters;
            };
          }
        ).__aiobVideoPromptTestUtils;
        return utils?.getDebugCountersForTests?.() ?? null;
      }
    });
  }, tabId);

  const counters = results[0]?.result;
  if (!counters) {
    throw new Error('Video prompt debug counters were not exposed by the content runtime.');
  }
  return counters;
}

export async function readHostShortcutCounters(page: Page): Promise<HostShortcutCounters> {
  const counters = await page.evaluate(() => {
    return (
      window as typeof window & {
        __hostShortcutCounters?: HostShortcutCounters;
      }
    ).__hostShortcutCounters;
  });
  if (!counters) {
    throw new Error('Host shortcut counters were not installed in the fixture.');
  }
  return counters;
}

// Two tiny silent fixtures, generated per color with:
// ffmpeg -f lavfi -i color=c=red:s=160x90:d=46:r=1 -an -c:v libvpx-vp9 -g 5 -speed 7 -bitexact bili-red.webm
export async function loadMedia(page: Page, color: 'red' | 'blue', time: number) {
  const bytes = await readFile('tests/e2e/fixtures/bili-' + color + '.webm');
  await page.locator('video').evaluate(
    async (video: HTMLVideoElement, args) => {
      const src = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(args.data), (char) => char.charCodeAt(0))], {
          type: 'video/webm'
        })
      );
      const ready = new Promise<void>((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true });
        video.addEventListener('error', () => reject(new Error('Decode failed')), { once: true });
      });
      video.src = src;
      await ready;
      const seeked = new Promise<void>((resolve) =>
        video.addEventListener('seeked', () => resolve(), { once: true })
      );
      video.currentTime = args.time;
      await seeked;
    },
    { data: bytes.toString('base64'), time }
  );
}

// Clock-only UI fixtures deliberately omit the decoder. Give just that
// element a ready clock. Any attached media still uses native readiness.
export async function installDecodedClock(extensionPage: Page, tabId: number) {
  await extensionPage.evaluate(async (id) => {
    await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => {
        const video = document.querySelector('.bpx-player-container video');
        if (!(video instanceof HTMLVideoElement)) throw Error('Missing fixture video');
        Object.defineProperty(video, 'readyState', {
          configurable: true,
          get: () =>
            video.src || video.currentSrc || video.srcObject || video.querySelector('source')
              ? Number(Reflect.get(HTMLMediaElement.prototype, 'readyState', video))
              : HTMLMediaElement.HAVE_CURRENT_DATA
        });
      }
    });
  }, tabId);
}

export async function installPlaybackFixture(
  extensionPage: Page,
  tabId: number,
  initiallyPaused: boolean
): Promise<void> {
  await extensionPage.evaluate(
    async ({ targetTabId, isInitiallyPaused }) => {
      await chrome.scripting.executeScript({
        target: { tabId: targetTabId },
        func: (initiallyPausedInContentWorld) => {
          const video = document.querySelector('video');
          if (!(video instanceof HTMLVideoElement)) {
            throw new Error('Missing video element for playback fixture.');
          }
          Object.defineProperty(video, 'readyState', {
            value: HTMLMediaElement.HAVE_CURRENT_DATA,
            configurable: true
          });
          let paused = initiallyPausedInContentWorld;
          const counters = {
            pause: 0,
            play: 0,
            playEvent: 0,
            paused
          };
          Object.defineProperty(video, 'paused', {
            configurable: true,
            get: () => paused
          });
          Object.defineProperty(video, 'currentTime', {
            configurable: true,
            get: () => 42,
            set: () => undefined
          });
          Object.defineProperty(video, 'pause', {
            configurable: true,
            value: () => {
              counters.pause += 1;
              paused = true;
              counters.paused = paused;
            }
          });
          Object.defineProperty(video, 'play', {
            configurable: true,
            value: () => {
              counters.play += 1;
              paused = false;
              counters.paused = paused;
              return Promise.resolve();
            }
          });

          (
            globalThis as typeof globalThis & {
              __videoPlaybackCounters?: VideoPlaybackCounters;
              __dispatchSyntheticVideoPlayForTests?: () => void;
            }
          ).__videoPlaybackCounters = counters;
          (
            globalThis as typeof globalThis & {
              __dispatchSyntheticVideoPlayForTests?: () => void;
            }
          ).__dispatchSyntheticVideoPlayForTests = () => {
            paused = false;
            counters.paused = paused;
            counters.playEvent += 1;
            video.dispatchEvent(new Event('play', { bubbles: true }));
          };
        },
        args: [isInitiallyPaused]
      });
    },
    { targetTabId: tabId, isInitiallyPaused: initiallyPaused }
  );
}

export async function readPlaybackCounters(
  extensionPage: Page,
  tabId: number
): Promise<VideoPlaybackCounters> {
  const results = await extensionPage.evaluate(async (targetTabId) => {
    return await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () =>
        (
          globalThis as typeof globalThis & {
            __videoPlaybackCounters?: VideoPlaybackCounters;
          }
        ).__videoPlaybackCounters ?? null
    });
  }, tabId);
  const counters = results[0]?.result;
  if (!counters) {
    throw new Error('Playback counters were not installed in the fixture.');
  }
  return counters;
}

export async function dispatchSyntheticVideoPlay(
  extensionPage: Page,
  tabId: number
): Promise<void> {
  await extensionPage.evaluate(async (targetTabId) => {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        (
          globalThis as typeof globalThis & {
            __dispatchSyntheticVideoPlayForTests?: () => void;
          }
        ).__dispatchSyntheticVideoPlayForTests?.();
      }
    });
  }, tabId);
}

export async function resetPlaybackCounters(extensionPage: Page, tabId: number): Promise<void> {
  await extensionPage.evaluate(async (targetTabId) => {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        const counters = window.__videoPlaybackCounters;
        if (!counters) {
          throw new Error('Playback counters were not installed in the fixture.');
        }
        counters.pause = 0;
        counters.play = 0;
        counters.playEvent = 0;
      }
    });
  }, tabId);
}

export async function installDelayedVideoCaptureStorageWrites(
  extensionPage: Page,
  tabId: number
): Promise<{
  release: () => Promise<void>;
  readDelayedWriteCount: () => Promise<number>;
}> {
  await extensionPage.evaluate(async (targetTabId) => {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        type StorageSetItem = { entries?: readonly object[] } | string | number | boolean | null;
        if (globalThis.__delayedVideoCaptureStorageWritesForTests) {
          return;
        }
        const storageArea = chrome.storage.local;
        const originalSet = storageArea.set.bind(storageArea);
        let delayedWriteCount = 0;
        let pendingWrite: (() => void) | null = null;
        const isVideoCapturePayload = (value: StorageSetItem): boolean => {
          if (!value || typeof value !== 'object') {
            return false;
          }
          return Array.isArray(value.entries);
        };
        Object.defineProperty(storageArea, 'set', {
          configurable: true,
          value: (items: Record<string, StorageSetItem>, callback?: () => void) => {
            const writeItems = () => {
              if (callback) {
                void originalSet(items, callback);
                return;
              }
              void originalSet(items);
            };
            if (!Object.values(items).some(isVideoCapturePayload)) {
              writeItems();
              return;
            }
            delayedWriteCount += 1;
            pendingWrite = writeItems;
          }
        });
        globalThis.__delayedVideoCaptureStorageWritesForTests = {
          readDelayedWriteCount: () => delayedWriteCount,
          release: () => {
            const write = pendingWrite;
            pendingWrite = null;
            write?.();
          }
        };
      }
    });
  }, tabId);

  return {
    readDelayedWriteCount: async () => {
      const results = await extensionPage.evaluate(async (targetTabId) => {
        return await chrome.scripting.executeScript({
          target: { tabId: targetTabId },
          func: () =>
            globalThis.__delayedVideoCaptureStorageWritesForTests?.readDelayedWriteCount() ?? 0
        });
      }, tabId);
      return results[0]?.result ?? 0;
    },
    release: async () => {
      await extensionPage.evaluate(async (targetTabId) => {
        await chrome.scripting.executeScript({
          target: { tabId: targetTabId },
          func: () => {
            globalThis.__delayedVideoCaptureStorageWritesForTests?.release();
          }
        });
      }, tabId);
    }
  };
}

export async function installVideoScreenshotProbe(
  extensionPage: Page,
  tabId: number
): Promise<void> {
  await extensionPage.evaluate(async (targetTabId) => {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        const runtimeGlobal: typeof globalThis & {
          __aiobP09VideoScreenshotProbe?: Omit<VideoScreenshotProbeState, 'pendingBlobCallbacks'>;
          __aiobP09VideoScreenshotPendingResolvers?: Array<(blob: Blob | null) => void>;
          __aiobP09CanvasPatched?: boolean;
        } = globalThis;

        const video = document.querySelector('video');
        if (!(video instanceof HTMLVideoElement)) {
          throw new Error('Missing video element for screenshot probe.');
        }

        runtimeGlobal.__aiobP09VideoScreenshotProbe = {
          currentTimeWrites: 0,
          drawImageCalls: 0,
          toBlobCalls: 0,
          toDataUrlCalls: 0
        };
        runtimeGlobal.__aiobP09VideoScreenshotPendingResolvers = [];

        let currentTime = 42;
        Object.defineProperty(video, 'currentTime', {
          configurable: true,
          get: () => currentTime,
          set: (value: number) => {
            if (Number.isFinite(value)) {
              currentTime = value;
            }
            runtimeGlobal.__aiobP09VideoScreenshotProbe!.currentTimeWrites += 1;
            queueMicrotask(() => {
              video.dispatchEvent(new Event('seeked', { bubbles: true }));
            });
          }
        });
        Object.defineProperty(video, 'readyState', {
          value: HTMLMediaElement.HAVE_CURRENT_DATA,
          configurable: true
        });
        Object.defineProperty(video, 'videoWidth', {
          configurable: true,
          get: () => 320
        });
        Object.defineProperty(video, 'videoHeight', {
          configurable: true,
          get: () => 180
        });

        if (!runtimeGlobal.__aiobP09CanvasPatched) {
          Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
            configurable: true,
            value: function getContext(type: string) {
              if (type !== '2d') {
                return null;
              }
              return {
                drawImage: () => {
                  runtimeGlobal.__aiobP09VideoScreenshotProbe!.drawImageCalls += 1;
                }
              };
            }
          });
          Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
            configurable: true,
            value: (callback: (blob: Blob | null) => void) => {
              runtimeGlobal.__aiobP09VideoScreenshotProbe!.toBlobCalls += 1;
              runtimeGlobal.__aiobP09VideoScreenshotPendingResolvers?.push(callback);
            }
          });
          Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
            configurable: true,
            value: () => {
              runtimeGlobal.__aiobP09VideoScreenshotProbe!.toDataUrlCalls += 1;
              return 'data:image/jpeg;base64,ZmFrZS1zY3JlZW5zaG90';
            }
          });
          runtimeGlobal.__aiobP09CanvasPatched = true;
        }
      }
    });
  }, tabId);
}

export async function readVideoScreenshotProbe(
  extensionPage: Page,
  tabId: number
): Promise<VideoScreenshotProbeState> {
  const results = await extensionPage.evaluate(async (targetTabId) => {
    return await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        const runtimeGlobal: typeof globalThis & {
          __aiobP09VideoScreenshotProbe?: Omit<VideoScreenshotProbeState, 'pendingBlobCallbacks'>;
          __aiobP09VideoScreenshotPendingResolvers?: Array<(blob: Blob | null) => void>;
        } = globalThis;
        const probe = runtimeGlobal.__aiobP09VideoScreenshotProbe;
        if (!probe) {
          return null;
        }
        return {
          ...probe,
          pendingBlobCallbacks: runtimeGlobal.__aiobP09VideoScreenshotPendingResolvers?.length ?? 0
        };
      }
    });
  }, tabId);

  const probe = results[0]?.result;
  if (!probe) {
    throw new Error('Video screenshot probe was not installed in the content runtime.');
  }
  return probe;
}

export async function releasePendingVideoScreenshotBlobs(
  extensionPage: Page,
  tabId: number,
  outcome: 'success' | 'failure'
): Promise<void> {
  await extensionPage.evaluate(
    async ({ targetTabId, nextOutcome }) => {
      await chrome.scripting.executeScript({
        target: { tabId: targetTabId },
        func: (blobOutcome) => {
          const runtimeGlobal: typeof globalThis & {
            __aiobP09VideoScreenshotPendingResolvers?: Array<(blob: Blob | null) => void>;
          } = globalThis;
          const pending = runtimeGlobal.__aiobP09VideoScreenshotPendingResolvers ?? [];
          const blob =
            blobOutcome === 'success'
              ? new Blob([Uint8Array.of(255, 216, 255, 217)], { type: 'image/jpeg' })
              : null;
          while (pending.length > 0) {
            pending.shift()?.(blob);
          }
        },
        args: [nextOutcome]
      });
    },
    { targetTabId: tabId, nextOutcome: outcome }
  );
}

export async function readVideoStorageSummary(extensionPage: Page): Promise<VideoStorageSummary> {
  const [cacheSummary, storageSummary] = await Promise.all([
    readVideoScreenshotCacheIndexedDbSummary(extensionPage),
    extensionPage.evaluate(
      async ({ storageKeyPrefix, indexKey, legacyCacheKeyPrefix, legacyCacheIndexKey }) => {
        const isRecord = (value: unknown): value is Record<string, unknown> =>
          typeof value === 'object' && value !== null;
        const toUnknownArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

        const rawStorage = await chrome.storage.local.get(null);
        const storage = isRecord(rawStorage) ? rawStorage : {};
        const drafts = Object.entries(storage)
          .filter(([key]) => key.startsWith(storageKeyPrefix) && key !== indexKey)
          .map(([key, value]) => {
            const envelope = isRecord(value) ? value : null;
            const payload = envelope && isRecord(envelope.payload) ? envelope.payload : null;
            const captures = payload ? toUnknownArray(payload.captures) : [];
            return {
              key,
              pageUrl:
                envelope && 'pageUrl' in envelope && typeof envelope.pageUrl === 'string'
                  ? envelope.pageUrl
                  : null,
              captureCount: captures.length,
              requestedScreenshotCount: captures.filter(
                (capture) => isRecord(capture) && capture.screenshotRequested === true
              ).length,
              screenshotRefCount: captures.filter(
                (capture) =>
                  isRecord(capture) &&
                  typeof capture.screenshotRef === 'object' &&
                  capture.screenshotRef !== null
              ).length,
              containsInlineScreenshotPayload: captures.some((capture) => {
                if (!isRecord(capture)) {
                  return false;
                }
                return (
                  'screenshot' in capture ||
                  'dataUrl' in capture ||
                  'content' in capture ||
                  Object.values(capture).some(
                    (field) => typeof field === 'string' && field.startsWith('data:image')
                  )
                );
              })
            };
          });
        const legacyStorageCacheEntryCount = Object.keys(storage).filter(
          (key) => key.startsWith(legacyCacheKeyPrefix) && key !== legacyCacheIndexKey
        ).length;
        return {
          drafts,
          legacyStorageCacheEntryCount
        };
      },
      {
        storageKeyPrefix: SESSION_DRAFT_STORAGE_PREFIX,
        indexKey: SESSION_DRAFT_INDEX_KEY,
        legacyCacheKeyPrefix: VIDEO_SCREENSHOT_CACHE_LEGACY_STORAGE_KEY_PREFIX,
        legacyCacheIndexKey: VIDEO_SCREENSHOT_CACHE_LEGACY_STORAGE_INDEX_KEY
      }
    )
  ]);

  return {
    ...storageSummary,
    ...cacheSummary
  };
}

export async function readVideoDraftEntries(extensionPage: Page): Promise<VideoDraftEntry[]> {
  return (await readVideoStorageSummary(extensionPage)).drafts;
}

export async function clearVideoScreenshotCacheStorage(extensionPage: Page): Promise<void> {
  await clearVideoScreenshotCacheIndexedDb(extensionPage);
  await extensionPage.evaluate(
    async ({ legacyCacheKeyPrefix }) => {
      const storage = await chrome.storage.local.get(null);
      const keys = Object.keys(storage).filter((key) => key.startsWith(legacyCacheKeyPrefix));
      if (keys.length > 0) {
        await chrome.storage.local.remove(keys);
      }
    },
    {
      legacyCacheKeyPrefix: VIDEO_SCREENSHOT_CACHE_LEGACY_STORAGE_KEY_PREFIX
    }
  );
}

export async function removeDraftScreenshotRefs(
  extensionPage: Page,
  pageUrl: string
): Promise<void> {
  await extensionPage.evaluate(async (targetPageUrl) => {
    const storage = await chrome.storage.local.get(null);
    const draftEntry = Object.entries(storage).find(([key, value]) => {
      if (!key.startsWith('aiob.sessionDraft') || key === 'aiob.sessionDraft.index.v1') {
        return false;
      }
      return (
        typeof value === 'object' &&
        value !== null &&
        'pageUrl' in value &&
        value.pageUrl === targetPageUrl
      );
    });
    if (!draftEntry) {
      throw new Error(`Missing stored draft for ${targetPageUrl}`);
    }
    const [draftKey, rawDraftValue] = draftEntry;
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null;
    if (
      !isRecord(rawDraftValue) ||
      !('payload' in rawDraftValue) ||
      !isRecord(rawDraftValue.payload)
    ) {
      throw new Error(`Stored draft for ${targetPageUrl} is not a video draft envelope.`);
    }

    const payload = rawDraftValue.payload;
    const rawCaptures = 'captures' in payload ? payload.captures : undefined;
    const captures: unknown[] = Array.isArray(rawCaptures) ? rawCaptures : [];
    const screenshotPayloadKeys = new Set(['screenshotRef', 'screenshot', 'dataUrl', 'content']);
    const nextCaptures = captures.map((capture) => {
      if (!isRecord(capture)) {
        return capture;
      }
      return Object.fromEntries(
        Object.entries(capture).filter(([key]) => !screenshotPayloadKeys.has(key))
      );
    });

    await chrome.storage.local.set({
      [draftKey]: {
        ...rawDraftValue,
        payload: {
          ...payload,
          captures: nextCaptures
        }
      }
    });
  }, pageUrl);
}

export async function startVideoMode(extensionPage: Page, tabId: number): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      const response = await extensionPage.evaluate(
        async (targetTabId): Promise<StartVideoModeResponse> => {
          // Mirror the context-menu action. Broadcasting can start an
          // additional empty video session in an injected child frame.
          const result: unknown = await chrome.tabs.sendMessage(
            targetTabId,
            {
              action: 'startVideoMode',
              frameId: 0,
              tabId: targetTabId
            },
            { frameId: 0 }
          );
          if (result && typeof result === 'object' && 'success' in result) {
            return {
              success: result.success === true,
              ...('alreadyActive' in result && result.alreadyActive === true
                ? { alreadyActive: true }
                : {})
            };
          }
          return { success: false };
        },
        tabId
      );

      expect(response.success).toBe(true);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isStartupRace = message.includes('Receiving end does not exist');
      if (!isStartupRace || attempt === 11) {
        throw error;
      }
      await extensionPage.waitForTimeout(250);
    }
  }
}

export async function closeVideoPanel(page: Page): Promise<void> {
  await page.locator('[data-role="close-btn"]').click();
  await expect(page.locator('[data-stitch-surface="video"]')).toHaveCount(0);
}

export async function captureFixtureSelectionWithShift(page: Page): Promise<void> {
  await page.keyboard.down('Shift');
  await selectFixtureText(page);
  await page.evaluate(() => {
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, shiftKey: true }));
  });
  await page.keyboard.up('Shift');
}

export async function churnBilibiliRuntime(page: Page): Promise<void> {
  await page.evaluate(() => {
    const danmakuRoot = document.querySelector('.bpx-player-render-dm-wrap');
    const commentRoot = document.getElementById('comment');
    for (let index = 0; index < 200; index += 1) {
      const dm = document.createElement('span');
      dm.className = 'bili-danmaku-x-dm';
      dm.textContent = `runtime-dm-${index}`;
      danmakuRoot?.appendChild(dm);
    }
    for (let index = 0; index < 40; index += 1) {
      const noise = document.createElement('div');
      noise.className = `comment-transient-${index}`;
      noise.textContent = `comment-noise-${index}`;
      commentRoot?.appendChild(noise);
      if (index % 2 === 0) {
        noise.remove();
      }
    }
  });
}

export function youtubeFixtureHtml(): string {
  return `<!doctype html>
    <html>
      <head><title>YouTube Listener Scope Fixture</title></head>
      <body>
        <main>
          <h1 id="video-title">Browser listener scope video</h1>
          <div id="movie_player" class="html5-video-player">
            <video></video>
            <div class="ytp-right-controls"></div>
          </div>
          <section id="comment">
            <p id="selectable">Browser selected fragment text</p>
          </section>
        </main>
        <script>
          window.__hostShortcutCounters = { keydown: 0, l: 0, m: 0, space: 0 };
          document.addEventListener('keydown', (event) => {
            window.__hostShortcutCounters.keydown += 1;
            if (event.key === 'l') window.__hostShortcutCounters.l += 1;
            if (event.key === 'm') window.__hostShortcutCounters.m += 1;
            if (event.key === ' ') window.__hostShortcutCounters.space += 1;
          });
        </script>
      </body>
    </html>`;
}

export function bilibiliFixtureHtml(): string {
  return `<!doctype html>
    <html>
      <head><title>Bilibili Listener Scope Fixture</title></head>
      <body>
        <main>
          <h1 class="video-title">Browser listener scope Bilibili video</h1>
          <div class="bpx-player-container">
            <video></video>
            <div class="bpx-player-control-bottom-right"></div>
            <div class="bpx-player-render-dm-wrap"></div>
          </div>
          <aside class="recommendations"></aside>
          <section id="comment">${buildBilibiliCommentsShadowFixture()}</section>
        </main>
      </body>
    </html>`;
}

export async function submitControlBarNote(
  page: Page,
  note: string,
  options: { captureScreenshotEnabled?: boolean } = {}
): Promise<void> {
  await page.locator('[data-aiob-video-control-bar-button="true"]').click();
  const input = page.locator('[data-aiob-video-control-bar-note-input="true"]');
  await expect(input).toBeVisible();
  if (options.captureScreenshotEnabled !== undefined) {
    await page
      .locator('[data-aiob-video-control-bar-popover="true"]')
      .locator('[data-preference="captureScreenshotEnabled"]')
      .setChecked(options.captureScreenshotEnabled);
  }
  await input.fill(note);
  await input.press('Enter');
}

export async function openVideoPanelFromControlBar(
  page: Page,
  note = 'Browser control bar note',
  options: { captureScreenshotEnabled?: boolean } = {}
): Promise<void> {
  await submitControlBarNote(page, note, options);
  await expect(page.locator('[data-stitch-surface="video"]')).toBeVisible({ timeout: 10000 });
}

export async function waitForPanelCaptureInputReady(input: Locator): Promise<void> {
  await expect(input).toBeVisible();
  await expect(input).toBeEditable();
  await expect
    .poll(
      async () =>
        await input.evaluate((element) => {
          if (!(element instanceof HTMLTextAreaElement)) {
            return { connected: false, active: false };
          }
          return {
            connected: element.isConnected,
            active: document.activeElement === element
          };
        }),
      {
        timeout: 10000,
        message: 'panel capture input never settled into an editable, focusable state'
      }
    )
    .toMatchObject({ connected: true });
}

export async function readControlBarGeometry(page: Page, targetSelector: string) {
  return await page.evaluate(readVideoControlBarGeometry, { targetSelector });
}

export function expectPxWithin(actual: number | null, expected: number): void {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual ?? Number.NaN) - expected)).toBeLessThanOrEqual(1);
}

export function expectHorizontallyCenteredUnlessClamped(
  horizontalCenterDelta: number | null
): void {
  expect(horizontalCenterDelta).not.toBeNull();
  expect(horizontalCenterDelta ?? Number.NaN).toBeLessThanOrEqual(1.5);
}

export async function expandVideoPanel(page: Page): Promise<void> {
  const surfaceWindow = page.locator('.video-surface-window').first();
  await expect(surfaceWindow).toBeVisible();
  const isCollapsed = await surfaceWindow.evaluate((element) =>
    element.classList.contains('is-collapsed')
  );
  if (isCollapsed) {
    // Auto-expansion can put Finish under the old window center. Click the header
    // padding so the next Shift-drag also has no selection anchor in the title.
    const header = surfaceWindow.locator('.surface-window-header');
    const position = await header.evaluate((element) => ({
      x: parseFloat(getComputedStyle(element).paddingLeft) / 2,
      y: element.clientHeight / 2
    }));
    await header.click({ position });
    await expect(surfaceWindow).not.toHaveClass(/is-collapsed/);
  }
}

export async function dragSelectBilibiliRichText(
  page: Page,
  fixtureId: string,
  options: { modifierKey?: 'Shift' | null } = {}
): Promise<void> {
  const content = page.locator(`bili-rich-text[data-fixture="${fixtureId}"] #contents`).first();
  await expect(content).toBeVisible();
  const box = await content.boundingBox();
  if (!box) {
    throw new Error(`Missing visible Bilibili rich text fixture: ${fixtureId}`);
  }

  const y = box.y + box.height / 2;
  const modifierKey = options.modifierKey === undefined ? 'Shift' : options.modifierKey;
  if (modifierKey) {
    await page.keyboard.down(modifierKey);
  }
  try {
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, y, { steps: 12 });
    await page.mouse.up();
  } finally {
    if (modifierKey) {
      await page.keyboard.up(modifierKey);
    }
  }
}

export async function countBilibiliRichTextHighlights(
  page: Page,
  fixtureId: string
): Promise<number> {
  return await page.evaluate((targetFixtureId) => {
    function findRichTextHost(root: ParentNode): HTMLElement | null {
      const direct = root.querySelector<HTMLElement>(
        `bili-rich-text[data-fixture="${targetFixtureId}"]`
      );
      if (direct) {
        return direct;
      }
      const elements = Array.from(root.querySelectorAll<HTMLElement>('*'));
      for (const element of elements) {
        if (!element.shadowRoot) {
          continue;
        }
        const nested = findRichTextHost(element.shadowRoot);
        if (nested) {
          return nested;
        }
      }
      return null;
    }

    const richText = findRichTextHost(document);
    return richText?.shadowRoot?.querySelectorAll('mark[data-video-fragment-id]').length ?? 0;
  }, fixtureId);
}

export async function isBilibiliRichTextHighlightVisible(
  page: Page,
  fixtureId: string
): Promise<boolean> {
  return await page.evaluate((targetFixtureId) => {
    function findRichTextHost(root: ParentNode): HTMLElement | null {
      const direct = root.querySelector<HTMLElement>(
        `bili-rich-text[data-fixture="${targetFixtureId}"]`
      );
      if (direct) {
        return direct;
      }
      const elements = Array.from(root.querySelectorAll<HTMLElement>('*'));
      for (const element of elements) {
        if (!element.shadowRoot) {
          continue;
        }
        const nested = findRichTextHost(element.shadowRoot);
        if (nested) {
          return nested;
        }
      }
      return null;
    }

    const richText = findRichTextHost(document);
    const mark = richText?.shadowRoot?.querySelector<HTMLElement>('mark[data-video-fragment-id]');
    if (!mark) {
      return false;
    }
    const style = getComputedStyle(mark);
    return style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)';
  }, fixtureId);
}
