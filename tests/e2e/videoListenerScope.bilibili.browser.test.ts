import { readFile } from 'node:fs/promises';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { injectContentRuntime, openFixtureWithRuntime } from './utils/contentRuntime';
import { prepareRecoverySession, recoveryDrafts } from './utils/sessionRecoveryHarness';
import { testWithExtension } from './utils/extensionFixture';
import { createOptionsFixture } from './utils/extensionOptions';
import {
  BILIBILI_MAIN_COMMENT_TEXT,
  BILIBILI_REPLY_COMMENT_TEXT,
  BILIBILI_URL,
  bilibiliFixtureHtml,
  churnBilibiliRuntime,
  closeVideoPanel,
  countBilibiliRichTextHighlights,
  dispatchSyntheticVideoPlay,
  dragSelectBilibiliRichText,
  expandVideoPanel,
  installDecodedClock,
  expectPxWithin,
  installPlaybackFixture,
  installVideoScreenshotProbe,
  isBilibiliRichTextHighlightVisible,
  openVideoPanelFromControlBar,
  readControlBarGeometry,
  readPlaybackCounters,
  readPromptCounters,
  readVideoDraftEntries,
  readVideoScreenshotProbe,
  releasePendingVideoScreenshotBlobs,
  resetPlaybackCounters,
  startVideoMode,
  waitForPanelCaptureInputReady
} from './utils/videoListenerScopeHarness';

export async function installDelayedVideoDraftStorageWrites(
  context: BrowserContext,
  extensionPage: Page,
  expectedComment: string
): Promise<{
  release: () => Promise<void>;
  readDelayedWriteCount: () => Promise<number>;
}> {
  const keepAliveName = 'aiob-test-video-draft-storage-gate';
  const background =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  await background.evaluate(
    ({ committedComment, portName }) => {
      const workerGlobal = globalThis as typeof globalThis & {
        __delayedVideoDraftStorageWritesForTests?: {
          readDelayedWriteCount: () => number;
          release: () => void;
        };
        __videoDraftStorageGatePortForTests?: chrome.runtime.Port;
      };
      chrome.runtime.onConnect.addListener((port) => {
        if (port.name === portName) {
          workerGlobal.__videoDraftStorageGatePortForTests = port;
        }
      });
      const storageArea = chrome.storage.local;
      const originalSet = storageArea.set.bind(storageArea) as (
        items: Record<string, unknown>,
        callback?: () => void
      ) => void;
      const pendingWrites: Array<() => void> = [];
      let delayedWriteCount = 0;
      let released = false;
      const containsCommittedCapture = (value: unknown): boolean => {
        if (typeof value !== 'object' || value === null || !('payload' in value)) return false;
        const payload = value.payload;
        if (typeof payload !== 'object' || payload === null || !('captures' in payload)) {
          return false;
        }
        const captures = payload.captures;
        return (
          Array.isArray(captures) &&
          captures.some(
            (capture) =>
              typeof capture === 'object' &&
              capture !== null &&
              'comment' in capture &&
              capture.comment === committedComment
          )
        );
      };
      Object.defineProperty(storageArea, 'set', {
        configurable: true,
        value: (items: Record<string, unknown>, callback?: () => void) => {
          const write = () => originalSet(items, callback);
          if (released || !Object.values(items).some(containsCommittedCapture)) {
            write();
            return;
          }
          delayedWriteCount += 1;
          pendingWrites.push(write);
        }
      });
      workerGlobal.__delayedVideoDraftStorageWritesForTests = {
        readDelayedWriteCount: () => delayedWriteCount,
        release: () => {
          released = true;
          pendingWrites.splice(0).forEach((write) => write());
        }
      };
    },
    { committedComment: expectedComment, portName: keepAliveName }
  );
  await extensionPage.evaluate((portName) => {
    const extensionGlobal = globalThis as typeof globalThis & {
      __videoDraftStorageGatePortForTests?: chrome.runtime.Port;
    };
    extensionGlobal.__videoDraftStorageGatePortForTests = chrome.runtime.connect({
      name: portName
    });
  }, keepAliveName);

  return {
    readDelayedWriteCount: () =>
      background.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __delayedVideoDraftStorageWritesForTests?: {
                readDelayedWriteCount: () => number;
              };
            }
          ).__delayedVideoDraftStorageWritesForTests?.readDelayedWriteCount() ?? 0
      ),
    release: async () => {
      await background.evaluate(() => {
        (
          globalThis as typeof globalThis & {
            __delayedVideoDraftStorageWritesForTests?: { release: () => void };
          }
        ).__delayedVideoDraftStorageWritesForTests?.release();
      });
      await extensionPage.evaluate(() => {
        const extensionGlobal = globalThis as typeof globalThis & {
          __videoDraftStorageGatePortForTests?: chrome.runtime.Port;
        };
        extensionGlobal.__videoDraftStorageGatePortForTests?.disconnect();
        delete extensionGlobal.__videoDraftStorageGatePortForTests;
      });
    }
  };
}

export function registerVideoListenerScopeBilibiliTests(): void {
  testWithExtension(
    'restores one Bilibili multipart draft after reloading another part and saves back to the original record',
    async ({ context, extensionPage }) => {
      await prepareRecoverySession({ context, extensionPage });
      const first = BILIBILI_URL + '?p=2';
      const html = bilibiliFixtureHtml();
      const { page, tabId } = await openFixtureWithRuntime(context, extensionPage, first, html);
      await context.route(BILIBILI_URL, (route) =>
        route.fulfill({ contentType: 'text/html', body: html })
      );
      await installDecodedClock(extensionPage, tabId);
      await startVideoMode(extensionPage, tabId);
      await expandVideoPanel(page);
      const add = page.locator('[data-role="add-btn"]');
      const groups = page.locator('.session-item-list h2');
      const markers = page.locator('.session-item-marker-time');
      await page.locator('video').evaluate((video: HTMLVideoElement) => {
        video.currentTime = 12;
      });
      await add.click();
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([{ pageUrl: first, captureCount: 1 }]);
      const original = (await readVideoDraftEntries(extensionPage))[0].key;
      await page.evaluate(() => history.pushState({}, '', location.pathname));
      await expect(groups).toHaveText(['P1', 'P2']);
      await page.locator('video').evaluate((video: HTMLVideoElement) => {
        video.currentTime = 6;
      });
      await add.click();
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([{ key: original, captureCount: 2 }]);
      await page.reload();
      await installDecodedClock(extensionPage, tabId);
      await injectContentRuntime(extensionPage, tabId);
      await expandVideoPanel(page);
      await expect(groups).toHaveText(['P1', 'P2']);
      await expect(markers).toHaveText(['00:06', '00:12']);
      await add.click();
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([{ key: original, pageUrl: first, captureCount: 3 }]);
      await expect(markers).toHaveText(['00:00', '00:06', '00:12']);
    }
  );

  testWithExtension(
    'reuses a cached Bilibili multipart screenshot across navigation and reload',
    async ({ context, extensionPage }) => {
      const html = bilibiliFixtureHtml();
      const initial = BILIBILI_URL + '?p=2';
      const { page, tabId } = await openFixtureWithRuntime(context, extensionPage, initial, html);
      await context.route(BILIBILI_URL, (route) =>
        route.fulfill({ contentType: 'text/html', body: html })
      );
      await installVideoScreenshotProbe(extensionPage, tabId);
      await startVideoMode(extensionPage, tabId);
      await expandVideoPanel(page);
      await page.locator('[data-role="add-btn"]').click();
      await expect
        .poll(() => readVideoScreenshotProbe(extensionPage, tabId))
        .toMatchObject({ pendingBlobCallbacks: 1 });
      await releasePendingVideoScreenshotBlobs(extensionPage, tabId, 'success');
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([{ screenshotRefCount: 1 }]);
      await page.evaluate(() => history.pushState({}, '', location.pathname));
      const dot = page.locator('.video-screenshot-toggle');
      await expect(page.locator('h2.is-current')).toHaveText('P1');
      await expect(dot).toBeEnabled();
      await dot.click();
      await expect(dot).toHaveAttribute('data-screenshot-state', 'on');
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([{ pageUrl: initial, screenshotRefCount: 1, requestedScreenshotCount: 1 }]);
      expect((await readVideoScreenshotProbe(extensionPage, tabId)).drawImageCalls).toBe(1);
      await page.reload();
      await injectContentRuntime(extensionPage, tabId);
      await expandVideoPanel(page);
      await expect(dot).toHaveAttribute('data-screenshot-state', 'on');
      await dot.click();
      await expect(dot).toHaveAttribute('data-screenshot-state', 'off');
      await expect(dot).toBeEnabled();
    }
  );

  testWithExtension(
    'rebinds a replaced Bilibili multipart player and keeps uncached screenshots on their own part',
    async ({ context, extensionPage }) => {
      await prepareRecoverySession({ context, extensionPage });
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        BILIBILI_URL,
        bilibiliFixtureHtml()
      );
      await installDecodedClock(extensionPage, tabId);
      await startVideoMode(extensionPage, tabId);
      await expandVideoPanel(page);
      const add = page.locator('[data-role="add-btn"]');
      const markers = page.locator('.session-item-marker-time');
      const dots = page.locator('.video-screenshot-toggle');
      const notebook = page.locator('.session-notebook-toggle');
      await page.locator('video').evaluate((video: HTMLVideoElement) => {
        video.currentTime = 5;
      });
      await add.click();
      await expect(markers).toHaveText(['00:05']);
      await page.evaluate(() => {
        document
          .querySelector('main')
          ?.insertAdjacentHTML(
            'beforeend',
            '<div id="multi_page"><ul class="cur-list"><li><a href="?p=2">Second</a></li></ul></div>'
          );
      });
      await expect(page.locator('.video-part-heading')).toHaveText('P1');
      await notebook.click();
      await expect(page.locator('.session-notebook-link')).toHaveText('P1 0:05');
      await notebook.click();
      await page.evaluate(() => history.pushState({}, '', '?p=2'));
      await expect(page.locator('h2.is-current')).toHaveText('P2');
      await page.locator('video').evaluate((old) => {
        const next = document.createElement('video');
        old.replaceWith(next);
        // An unrelated preview must not win merely because it appears first.
        document.body.prepend(document.createElement('video'));
        next.currentTime = 39;
      });
      await installDecodedClock(extensionPage, tabId);
      await page.locator('.bpx-player-container video').dispatchEvent('loadedmetadata');
      await add.click();
      await expect(markers).toHaveText(['00:05', '00:39']);
      await expect(dots.first()).toBeDisabled();
      await expect(dots.last()).toBeEnabled();
      await notebook.click();
      await expect(page.locator('.session-notebook-dot').first()).toBeDisabled();
      await notebook.click();
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([{ captureCount: 2, requestedScreenshotCount: 0 }]);
      await page.locator('.export-destination-row summary').click();
      await page.locator('[data-destination-id="downloads"]').click();
      await page.locator('[data-action-id="video:finish"]').click();
      const notes = () =>
        extensionPage.evaluate(async () =>
          (await chrome.downloads.search({ state: 'complete' }))
            .filter((f) => f.filename.endsWith('.md'))
            .map((f) => f.filename)
        );
      await expect.poll(notes, { timeout: 30000 }).toHaveLength(1);
      const saved = await readFile((await notes())[0], 'utf8');
      expect(saved).toContain('[P1 0:05]');
      expect(saved).toContain('[P2 0:39](https://www.bilibili.com/video/BV1browser?p=2&t=39)');
    }
  );

  testWithExtension(
    'shows Bilibili multipart timestamps before export and follows part changes',
    async ({ context, extensionPage }, testInfo) => {
      await prepareRecoverySession({ context, extensionPage });
      await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'zh-CN' }));
      const html = bilibiliFixtureHtml()
        .replace('Browser listener scope Bilibili video', 'Python 入门教程')
        .replace(
          '</main>',
          `
      <div id="multi_page"><ul class="cur-list">
        <li class="on"><a href="?p=1">Intro</a></li>
        <li><a href="?p=2">Demo</a></li>
      </ul></div></main>`
        );
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        BILIBILI_URL,
        html
      );
      await page.locator('video').evaluate((video: HTMLVideoElement) => {
        video.currentTime = 5;
      });
      await installDecodedClock(extensionPage, tabId);
      await startVideoMode(extensionPage, tabId);
      await expandVideoPanel(page);
      const panel = page.locator('[data-stitch-surface="video"]');
      const title = panel.locator('.surface-window-title');
      const markers = panel.locator('.session-item-marker-time');
      const headings = panel.locator('.session-item-list h2');
      await expect(title).toHaveText('视频片段捕捉');
      await expect(headings).toHaveText(['P1']);
      await panel.locator('[data-action-id="session:dismissFirstUseGuide"]').click();
      const comments = panel.locator('[data-capture-input]');
      await panel.locator('[data-role="add-btn"]').click();
      await expect(markers).toHaveText(['00:05']);
      await comments.first().fill('变量的定义');
      await comments.first().press('Enter');
      await page.evaluate(() => history.pushState({}, '', '?p=2'));
      await expect(title).toHaveText('视频片段捕捉');
      await expect(headings).toHaveText(['P1', 'P2']);
      await expect(markers).toHaveText(['00:05']);
      await panel.locator('[data-role="add-btn"]').click();
      await expect(panel.locator('.session-item-list h2, .session-item-marker-time')).toHaveText([
        'P1',
        '00:05',
        'P2',
        '00:05'
      ]);
      await comments.nth(1).fill('函数的定义');
      await comments.nth(1).press('Enter');
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([{ pageUrl: BILIBILI_URL, captureCount: 2 }]);
      await expect(panel.locator('[data-session-status]')).toHaveText('2');
      await panel.locator('.session-notebook-toggle').click();
      const links = panel.locator('.session-notebook-editor [data-notebook-capture-id]');
      await expect(links).toHaveText(['P1 0:05', 'P2 0:05']);
      await expect(links.nth(1)).toHaveAttribute('href', /p=2&t=5/);
      await panel.locator('.session-notebook-toggle').click();
      await page.goBack();
      await expect(title).toHaveText('视频片段捕捉');
      await expect(panel.locator('h2.is-current')).toHaveText('P1');
      await expect(panel.locator('.session-item-list h2, .session-item-marker-time')).toHaveText([
        'P1',
        '00:05',
        'P2',
        '00:05'
      ]);
      await page.locator('video').evaluate((video: HTMLVideoElement) => {
        video.currentTime = 38;
      });
      await panel.locator('[data-role="add-btn"]').click();
      await expect(panel.locator('.session-item-list h2, .session-item-marker-time')).toHaveText([
        'P1',
        '00:05',
        '00:38',
        'P2',
        '00:05'
      ]);
      await comments.nth(1).fill('常用数据类型');
      await comments.nth(1).press('Enter');
      await expect(comments.nth(2)).toHaveValue('函数的定义');
      await expect(panel.locator('[data-session-status]')).toHaveText('3');
      await title.click();
      await panel
        .locator('.video-surface-window')
        .screenshot({ path: testInfo.outputPath('grouped-parts.png') });
      const partTwo = 'https://www.bilibili.com/video/BV1browser?p=2&t=5';
      await context.route(partTwo, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<main>Part two</main>' })
      );
      const opened = context.waitForEvent('page');
      await markers.nth(2).click();
      const target = await opened;
      await expect(target).toHaveURL(partTwo);
      await target.close();
      await page.bringToFront();
      await panel.locator('.export-destination-row summary').click();
      await panel.locator('[data-destination-id="downloads"]').click();
      await panel.locator('[data-action-id="video:finish"]').click();
      const notes = () =>
        extensionPage.evaluate(async () =>
          (await chrome.downloads.search({ state: 'complete' }))
            .filter((file) => file.filename.endsWith('.md'))
            .map((file) => file.filename)
        );
      await expect.poll(notes, { timeout: 30000 }).toHaveLength(1);
      const markdown = await readFile((await notes())[0], 'utf8');
      expect(markdown).toContain(
        '[P1 0:05](https://www.bilibili.com/video/BV1browser?t=5&p=1) 变量的定义'
      );
      expect(markdown).toContain(
        '[P1 0:38](https://www.bilibili.com/video/BV1browser?t=38&p=1) 常用数据类型'
      );
      expect(markdown).toContain(
        '[P2 0:05](https://www.bilibili.com/video/BV1browser?p=2&t=5) 函数的定义'
      );
    }
  );
  testWithExtension(
    'discovers a late nested Bilibili shadow root while the active session has zero fragments',
    async ({ context, extensionPage }) => {
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?late-zero-fragment-shadow=1`,
        bilibiliFixtureHtml()
      );
      await page.evaluate(() => {
        document.querySelectorAll('bili-comments').forEach((element) => element.remove());
      });
      await startVideoMode(extensionPage, tabId);
      await expandVideoPanel(page);
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(0);

      await page.evaluate(() => {
        const outer = document.createElement('bili-comments');
        outer.dataset.fixture = 'late-comments';
        outer.attachShadow({ mode: 'open' }).innerHTML = '<div id="contents"></div>';
        document.body.append(outer);
      });
      await page.waitForTimeout(180);
      await page.evaluate(() => {
        const outer = document.querySelector<HTMLElement>(
          'bili-comments[data-fixture="late-comments"]'
        );
        const contents = outer?.shadowRoot?.querySelector('#contents');
        if (!contents) throw new Error('late outer comments root was not mounted');
        const thread = document.createElement('bili-comment-thread-renderer');
        thread.dataset.fixture = 'late-thread';
        const threadRoot = thread.attachShadow({ mode: 'open' });
        const comment = document.createElement('bili-comment-renderer');
        const commentRoot = comment.attachShadow({ mode: 'open' });
        const richText = document.createElement('bili-rich-text');
        richText.dataset.fixture = 'late-zero-fragment-rich-text';
        richText.attachShadow({ mode: 'open' }).innerHTML =
          '<div id="contents">Late nested comment without fragments</div>';
        commentRoot.append(richText);
        threadRoot.append(comment);
        contents.append(thread);
      });

      await dragSelectBilibiliRichText(page, 'late-zero-fragment-rich-text', {
        modifierKey: null
      });
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
      await expect(page.locator('[data-role="capture-item"]').last()).toContainText(
        'Late nested comment without fragments'
      );
    }
  );

  testWithExtension(
    'keeps Bilibili danmaku churn out of prompt startup work',
    async ({ context, extensionPage }) => {
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        BILIBILI_URL,
        bilibiliFixtureHtml()
      );

      await expect(page.locator('[data-aiob-video-control-bar-button="true"]')).toHaveCount(1);
      await expect(page.locator('[data-stitch-surface="video"]')).toHaveCount(0);
      await expect(page.locator('#aiob-video-floating-prompt')).toHaveCount(0);
      const beforeGeometry = await readControlBarGeometry(page, '.bpx-player-control-bottom-right');
      expect(beforeGeometry.button?.parentMatchesTarget).toBe(true);
      expect(beforeGeometry.button?.isFirstElementChild).toBe(true);
      expect(beforeGeometry.icon).not.toBeNull();
      expectPxWithin(beforeGeometry.button?.computed.width ?? null, 25);
      expectPxWithin(beforeGeometry.button?.computed.height ?? null, 25);
      expectPxWithin(beforeGeometry.button?.computed.marginLeft ?? null, 6);
      expectPxWithin(beforeGeometry.button?.computed.marginRight ?? null, 6);
      expectPxWithin(beforeGeometry.button?.computed.translateY ?? null, -4);
      const before = await readPromptCounters(extensionPage, tabId);

      await page.evaluate(() => {
        const root = document.querySelector('.bpx-player-render-dm-wrap');
        for (let index = 0; index < 200; index += 1) {
          const node = document.createElement('span');
          node.className = 'bili-danmaku-x-dm';
          node.textContent = `dm-${index}`;
          root?.appendChild(node);
        }
      });
      await page.waitForTimeout(250);

      const after = await readPromptCounters(extensionPage, tabId);
      const afterGeometry = await readControlBarGeometry(page, '.bpx-player-control-bottom-right');
      await expect(page.locator('[data-aiob-video-control-bar-button="true"]')).toHaveCount(1);
      await expect(page.locator('[data-stitch-surface="video"]')).toHaveCount(0);
      await expect(page.locator('#aiob-video-floating-prompt')).toHaveCount(0);
      expect(afterGeometry.button?.parentMatchesTarget).toBe(true);
      expect(afterGeometry.button?.isFirstElementChild).toBe(true);
      expectPxWithin(afterGeometry.button?.computed.width ?? null, 25);
      expectPxWithin(afterGeometry.button?.computed.height ?? null, 25);
      expectPxWithin(afterGeometry.button?.computed.marginLeft ?? null, 6);
      expectPxWithin(afterGeometry.button?.computed.marginRight ?? null, 6);
      expectPxWithin(afterGeometry.button?.computed.translateY ?? null, -4);
      expect(after.evaluateCount).toBe(before.evaluateCount);
      expect(after.controlButtonSyncCount).toBe(before.controlButtonSyncCount);
      expect(after.floatingPromptMountCount).toBe(before.floatingPromptMountCount);
    }
  );

  testWithExtension(
    'restores playback after panel add-note Enter only for videos that were playing',
    async ({ context, extensionPage }) => {
      const { page: playingPage, tabId: playingTabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        BILIBILI_URL,
        bilibiliFixtureHtml()
      );
      await installPlaybackFixture(extensionPage, playingTabId, false);
      await openVideoPanelFromControlBar(playingPage, 'Seed panel note test');
      await expandVideoPanel(playingPage);
      await resetPlaybackCounters(extensionPage, playingTabId);

      await playingPage.locator('[data-action-id="video:add-note"]').click();
      const playingInput = playingPage.locator('[data-capture-input]').last();
      await waitForPanelCaptureInputReady(playingInput);
      await expect
        .poll(() =>
          readPlaybackCounters(extensionPage, playingTabId).then((counters) => counters.pause)
        )
        .toBe(1);
      await dispatchSyntheticVideoPlay(extensionPage, playingTabId);
      await expect
        .poll(() =>
          readPlaybackCounters(extensionPage, playingTabId).then((counters) => counters.pause)
        )
        .toBe(2);

      const delayedStorage = await installDelayedVideoDraftStorageWrites(
        context,
        extensionPage,
        'Panel add note'
      );
      await playingInput.fill('Panel add note');
      await playingInput.press('Enter');
      await expect.poll(delayedStorage.readDelayedWriteCount).toBe(1);
      await expect
        .poll(() =>
          readPlaybackCounters(extensionPage, playingTabId).then((counters) => counters.play)
        )
        .toBe(0);
      await delayedStorage.release();
      await expect(playingInput).toHaveValue('Panel add note');
      await expect
        .poll(async () => ({
          delayedWriteCount: await delayedStorage.readDelayedWriteCount(),
          play: (await readPlaybackCounters(extensionPage, playingTabId)).play
        }))
        .toEqual({ delayedWriteCount: 1, play: 1 });

      await installPlaybackFixture(extensionPage, playingTabId, true);
      await resetPlaybackCounters(extensionPage, playingTabId);

      await playingPage.locator('[data-action-id="video:add-note"]').click();
      const pausedInput = playingPage.locator('[data-capture-input]').last();
      await waitForPanelCaptureInputReady(pausedInput);
      await pausedInput.fill('Paused panel note');
      await pausedInput.press('Enter');
      await expect
        .poll(() => readPlaybackCounters(extensionPage, playingTabId), {
          timeout: 10000,
          message: 'paused panel add-note unexpectedly changed playback counters'
        })
        .toMatchObject({ pause: 0, play: 0 });
    }
  );

  testWithExtension(
    'captures and highlights Bilibili rich text selected by real mouse drag in nested shadow roots',
    async ({ context, extensionPage }) => {
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        BILIBILI_URL,
        bilibiliFixtureHtml(),
        createOptionsFixture(
          {
            selectionTriggerMode: 'modifier',
            selectionModifierKeys: ['shift']
          },
          { highlightTheme: 'neonOrange' }
        )
      );

      await installDecodedClock(extensionPage, tabId);
      const seed = 'Bilibili seed capture';
      await openVideoPanelFromControlBar(page, seed);
      const captures = page.locator('[data-role="capture-item"]');
      // The panel mounts before the control-bar timestamp is added.
      await expect(captures).toHaveCount(1);
      await expect(captures.locator('[data-capture-input]')).toHaveValue(seed);
      const panel = page.locator('.video-surface-window');
      await expect(panel).toHaveClass(/is-collapsed/);
      const finishClicks = await panel.evaluateHandle((element) => {
        let count = 0;
        element.addEventListener('click', (event) => {
          if (!(event.target instanceof Element)) return;
          if (event.target.closest('[data-action-id="video:finish"]')) count++;
        });
        return () => count;
      });

      await dragSelectBilibiliRichText(page, 'main-rich-text');
      await expect(captures).toHaveCount(2);
      await expandVideoPanel(page);
      await expect(captures.last()).toContainText(BILIBILI_MAIN_COMMENT_TEXT);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(1);
      await expect
        .poll(() => isBilibiliRichTextHighlightVisible(page, 'main-rich-text'))
        .toBe(true);
      expect(await finishClicks.evaluate((read) => read())).toBe(0);

      await page.locator('[data-action-id="session:toggleCollapse"]').click();
      await expect(panel).toHaveClass(/is-collapsed/);
      await dragSelectBilibiliRichText(page, 'reply-rich-text');
      await expect(captures).toHaveCount(3);
      await expandVideoPanel(page);
      await expect(captures.last()).toContainText(BILIBILI_REPLY_COMMENT_TEXT);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'reply-rich-text')).toBe(1);
      await expect
        .poll(() => isBilibiliRichTextHighlightVisible(page, 'reply-rich-text'))
        .toBe(true);

      await expect
        .poll(async () =>
          (await recoveryDrafts(extensionPage, BILIBILI_URL)).map((draft) => draft.record.payload)
        )
        .toMatchObject([
          {
            captures: [
              { kind: 'timestamp', comment: seed, screenshotRequested: true },
              { kind: 'fragment', selectedText: BILIBILI_MAIN_COMMENT_TEXT },
              { kind: 'fragment', selectedText: BILIBILI_REPLY_COMMENT_TEXT }
            ]
          }
        ]);
      expect(await finishClicks.evaluate((read) => read())).toBe(0);
      await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
      expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
    }
  );

  testWithExtension(
    'honors disabled and direct trigger modes for Bilibili shadow-root drag selection',
    async ({ context, extensionPage }) => {
      const { page: disabledPage, tabId: disabledTabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?selection-trigger=disabled`,
        bilibiliFixtureHtml(),
        createOptionsFixture({ selectionTriggerMode: 'disabled' })
      );
      await installDecodedClock(extensionPage, disabledTabId);
      await openVideoPanelFromControlBar(disabledPage, 'Disabled trigger seed');
      await expandVideoPanel(disabledPage);
      // Surface visibility can precede the first timestamp. Count only after it appears.
      await expect(
        disabledPage.locator('[data-role="capture-item"] [data-capture-input]').last()
      ).toHaveValue('Disabled trigger seed');
      const disabledInitialCount = await disabledPage.locator('[data-role="capture-item"]').count();

      await dragSelectBilibiliRichText(disabledPage, 'main-rich-text', { modifierKey: null });

      await expect(disabledPage.locator('[data-role="capture-item"]')).toHaveCount(
        disabledInitialCount
      );
      await expect
        .poll(() => countBilibiliRichTextHighlights(disabledPage, 'main-rich-text'))
        .toBe(0);

      const { page: directPage, tabId: directTabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?selection-trigger=direct`,
        bilibiliFixtureHtml(),
        createOptionsFixture({ selectionTriggerMode: 'direct' })
      );
      await installDecodedClock(extensionPage, directTabId);
      await openVideoPanelFromControlBar(directPage, 'Direct trigger seed');
      await expandVideoPanel(directPage);
      await expect(
        directPage.locator('[data-role="capture-item"] [data-capture-input]').last()
      ).toHaveValue('Direct trigger seed');
      const directInitialCount = await directPage.locator('[data-role="capture-item"]').count();

      await dragSelectBilibiliRichText(directPage, 'main-rich-text', { modifierKey: null });

      await expect(directPage.locator('[data-role="capture-item"]')).toHaveCount(
        directInitialCount + 1
      );
      await expect(directPage.locator('[data-role="capture-item"]').last()).toContainText(
        BILIBILI_MAIN_COMMENT_TEXT
      );
      await expect
        .poll(() => countBilibiliRichTextHighlights(directPage, 'main-rich-text'))
        .toBe(1);
    }
  );

  testWithExtension(
    'toggles Bilibili timestamp screenshots from the status dot hit area',
    async ({ context, extensionPage }) => {
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?screenshot-dot-hit-area=1`,
        bilibiliFixtureHtml()
      );
      await installDecodedClock(extensionPage, tabId);

      await openVideoPanelFromControlBar(page, 'Bilibili screenshot dot toggle');
      await expandVideoPanel(page);

      const firstCapture = page.locator('[data-role="capture-item"]').first();
      const screenshotToggle = firstCapture.locator('[data-action-id="video:toggle-screenshot"]');
      await expect(screenshotToggle).toHaveAttribute('aria-pressed', 'true');
      await expect
        .poll(async () => await screenshotToggle.getAttribute('data-screenshot-state'))
        .toMatch(/^(pending|on)$/);
      await expect(screenshotToggle).toBeVisible();

      const toggleBox = await screenshotToggle.boundingBox();
      if (!toggleBox) {
        throw new Error('Missing Bilibili screenshot toggle hit area.');
      }
      expect(toggleBox.width).toBeGreaterThanOrEqual(24);
      expect(toggleBox.height).toBeGreaterThanOrEqual(24);

      await page.mouse.click(toggleBox.x + 16, toggleBox.y + toggleBox.height / 2);

      await expect(screenshotToggle).toHaveAttribute('data-screenshot-state', 'off');
      await expect(screenshotToggle).toHaveAttribute('aria-pressed', 'false');

      await page.mouse.click(toggleBox.x + 16, toggleBox.y + toggleBox.height / 2);
      await expect(screenshotToggle).toHaveAttribute('aria-pressed', 'true');
      await expect
        .poll(async () => await screenshotToggle.getAttribute('data-screenshot-state'))
        .toMatch(/^(pending|on)$/);
    }
  );

  testWithExtension(
    'toggles Bilibili panel-added timestamp screenshots from the near-dot marker area',
    async ({ context, extensionPage }) => {
      const options = createOptionsFixture();
      options.video.controlBarScreenshot = false;
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?screenshot-visible-off-dot=1`,
        bilibiliFixtureHtml(),
        options
      );

      await installVideoScreenshotProbe(extensionPage, tabId);
      await startVideoMode(extensionPage, tabId);
      await expandVideoPanel(page);
      await page.locator('[data-role="add-btn"]').click();
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);

      const firstCapture = page.locator('[data-role="capture-item"]').first();
      const marker = firstCapture.locator('.video-timestamp-marker');
      const screenshotToggle = firstCapture.locator('[data-action-id="video:toggle-screenshot"]');
      await expect(screenshotToggle).toHaveAttribute('data-screenshot-state', 'off');
      await expect(screenshotToggle).toHaveAttribute('aria-pressed', 'false');
      await expect
        .poll(() => readVideoScreenshotProbe(extensionPage, tabId), {
          timeout: 10000,
          message: 'Bilibili timestamp screenshot preparation did not start'
        })
        .toMatchObject({
          currentTimeWrites: 0,
          drawImageCalls: 1,
          toBlobCalls: 1,
          toDataUrlCalls: 0,
          pendingBlobCallbacks: 1
        });

      await releasePendingVideoScreenshotBlobs(extensionPage, tabId, 'success');
      await expect
        .poll(() => readVideoScreenshotProbe(extensionPage, tabId), {
          timeout: 10000,
          message: 'Bilibili timestamp screenshot preparation did not complete'
        })
        .toMatchObject({
          currentTimeWrites: 0,
          drawImageCalls: 1,
          toBlobCalls: 1,
          toDataUrlCalls: 0,
          pendingBlobCallbacks: 0
        });
      await expect(screenshotToggle).toHaveAttribute('data-screenshot-state', 'off');
      await expect(screenshotToggle).toHaveAttribute('aria-pressed', 'false');

      const markerBox = await marker.boundingBox();
      if (!markerBox) {
        throw new Error('Missing Bilibili screenshot marker area.');
      }

      await page.mouse.click(markerBox.x - 17, markerBox.y + markerBox.height / 2);

      await expect(screenshotToggle).toHaveAttribute('aria-pressed', 'true');
      await expect(screenshotToggle).toHaveAttribute('data-screenshot-state', 'on');
      await expect
        .poll(async () => {
          const entries = await readVideoDraftEntries(extensionPage);
          return entries[0]?.requestedScreenshotCount ?? 0;
        })
        .toBe(1);
    }
  );

  testWithExtension(
    'creates Bilibili control-bar captures with screenshot intent after enabling the popover option',
    async ({ context, extensionPage }) => {
      const options = createOptionsFixture();
      options.video.controlBarScreenshot = false;
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?screenshot-popover-toggle=1`,
        bilibiliFixtureHtml(),
        options
      );
      await installDecodedClock(extensionPage, tabId);

      await openVideoPanelFromControlBar(page, 'Bilibili checkbox screenshot', {
        captureScreenshotEnabled: true
      });
      await expandVideoPanel(page);

      const firstCapture = page.locator('[data-role="capture-item"]').first();
      const screenshotToggle = firstCapture.locator('[data-action-id="video:toggle-screenshot"]');
      await expect(screenshotToggle).toHaveAttribute('aria-pressed', 'true');
      await expect
        .poll(async () => await screenshotToggle.getAttribute('data-screenshot-state'))
        .toMatch(/^(pending|on)$/);
      await expect
        .poll(async () => {
          const entries = await readVideoDraftEntries(extensionPage);
          return entries[0]?.requestedScreenshotCount ?? 0;
        })
        .toBe(1);
    }
  );

  testWithExtension(
    'restores Bilibili shadow rich-text capture after session restart without duplicate captures',
    async ({ context, extensionPage }) => {
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?p09=shadow-restart`,
        bilibiliFixtureHtml(),
        createOptionsFixture(
          {
            selectionTriggerMode: 'modifier',
            selectionModifierKeys: ['shift']
          },
          { highlightTheme: 'neonOrange' }
        )
      );

      await expect(page.locator('[data-aiob-video-control-bar-button="true"]')).toHaveCount(1);
      await startVideoMode(extensionPage, tabId);
      await expect(page.locator('[data-role="finish-btn"]')).toBeVisible({ timeout: 10000 });
      await expandVideoPanel(page);

      await dragSelectBilibiliRichText(page, 'main-rich-text');
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
      await expect(page.locator('[data-role="capture-item"]').last()).toContainText(
        BILIBILI_MAIN_COMMENT_TEXT
      );
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(1);

      await closeVideoPanel(page);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(0);

      await startVideoMode(extensionPage, tabId);
      await expect(page.locator('[data-role="finish-btn"]')).toBeVisible({ timeout: 10000 });
      await expandVideoPanel(page);
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(0);

      await dragSelectBilibiliRichText(page, 'main-rich-text');
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
      await expect(page.locator('[data-role="capture-item"]').last()).toContainText(
        BILIBILI_MAIN_COMMENT_TEXT
      );
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(1);
      await expect
        .poll(() => isBilibiliRichTextHighlightVisible(page, 'main-rich-text'))
        .toBe(true);
    }
  );

  testWithExtension(
    'keeps Bilibili danmaku and comment churn from duplicating restores or capture listeners',
    async ({ context, extensionPage }) => {
      const { page, tabId } = await openFixtureWithRuntime(
        context,
        extensionPage,
        `${BILIBILI_URL}?p09=comment-churn`,
        bilibiliFixtureHtml(),
        createOptionsFixture(
          {
            selectionTriggerMode: 'modifier',
            selectionModifierKeys: ['shift']
          },
          { highlightTheme: 'neonOrange' }
        )
      );

      await expect(page.locator('[data-aiob-video-control-bar-button="true"]')).toHaveCount(1);
      await startVideoMode(extensionPage, tabId);
      await expect(page.locator('[data-role="finish-btn"]')).toBeVisible({ timeout: 10000 });
      await expandVideoPanel(page);

      await dragSelectBilibiliRichText(page, 'main-rich-text');
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(1);

      await churnBilibiliRuntime(page);
      await page.waitForTimeout(350);
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(1);

      await dragSelectBilibiliRichText(page, 'reply-rich-text');
      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(2);
      await expect(page.locator('[data-role="capture-item"]').last()).toContainText(
        BILIBILI_REPLY_COMMENT_TEXT
      );
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(1);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'reply-rich-text')).toBe(1);
      await expect
        .poll(() => isBilibiliRichTextHighlightVisible(page, 'reply-rich-text'))
        .toBe(true);

      await page.evaluate(
        ({ mainText, replyText }) => {
          const current = document.querySelector('bili-comments');
          if (!current) throw new Error('Missing current Bilibili comments host.');
          const createRichText = (fixtureId: string, html: string): HTMLElement => {
            const host = document.createElement('bili-rich-text');
            host.dataset.fixture = fixtureId;
            host.attachShadow({ mode: 'open' }).innerHTML =
              `<div id="contents" class="rich-text-content">${html}</div>`;
            return host;
          };
          const createComment = (
            tagName: 'bili-comment-renderer' | 'bili-comment-reply-renderer',
            fixtureId: string,
            richText: HTMLElement
          ): HTMLElement => {
            const host = document.createElement(tagName);
            host.dataset.fixture = fixtureId;
            const root = host.attachShadow({ mode: 'open' });
            root.append(richText);
            return host;
          };
          const replacement = document.createElement('bili-comments');
          replacement.dataset.fixture = 'comments-replacement';
          const replacementRoot = replacement.attachShadow({ mode: 'open' });
          const contents = document.createElement('div');
          contents.id = 'contents';
          const thread = document.createElement('bili-comment-thread-renderer');
          const threadRoot = thread.attachShadow({ mode: 'open' });
          threadRoot.append(
            createComment(
              'bili-comment-renderer',
              'main-comment-replacement',
              createRichText('main-rich-text', `<span>${mainText}</span>`)
            ),
            createComment(
              'bili-comment-reply-renderer',
              'reply-comment-replacement',
              createRichText('reply-rich-text', `<span>${replyText}</span>`)
            )
          );
          contents.append(thread);
          replacementRoot.append(contents);
          current.replaceWith(replacement);
        },
        { mainText: BILIBILI_MAIN_COMMENT_TEXT, replyText: BILIBILI_REPLY_COMMENT_TEXT }
      );

      await expect(page.locator('[data-role="capture-item"]')).toHaveCount(2);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'main-rich-text')).toBe(1);
      await expect.poll(() => countBilibiliRichTextHighlights(page, 'reply-rich-text')).toBe(1);
    }
  );
}
