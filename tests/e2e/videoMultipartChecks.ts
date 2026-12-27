import { basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { testWithExtension as test } from './utils/extensionFixture';
import {
  openFixtureWithRuntime,
  openFixturePage,
  injectContentRuntime,
  findCurrentTabId
} from './utils/contentRuntime';
import { prepareRecoverySession } from './utils/sessionRecoveryHarness';
import {
  BILIBILI_URL,
  bilibiliFixtureHtml,
  expandVideoPanel,
  installDecodedClock,
  startVideoMode,
  readVideoDraftEntries,
  installVideoScreenshotProbe,
  readVideoScreenshotProbe,
  releasePendingVideoScreenshotBlobs
} from './utils/videoListenerScopeHarness';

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

async function confirmOpaqueLoad(page: Page, part: number) {
  const confirm = page.locator('[data-confirm-video-part]');
  await expect(confirm).toContainText('P' + part);
  await confirm.click();
  await expect(confirm).toHaveCount(0);
}

export async function download(
  page: Page,
  extension: Page,
  images: number,
  duringFinish?: () => Promise<void>
) {
  await page.locator('.export-destination-row summary').click();
  await page.locator('[data-destination-id="downloads"]').click();
  await page.locator('[data-action-id="video:finish"]').click();
  if (duringFinish) {
    await expect(page.locator('[data-action-id="video:finish"]')).toBeDisabled();
    await duringFinish();
  }
  const files = () =>
    extension.evaluate(async () =>
      (await chrome.downloads.search({ state: 'complete' })).map((f) => f.filename)
    );
  await expect.poll(files, { timeout: 30000 }).toHaveLength(1 + images);
  const paths = await files();
  const note = paths.find((path) => path.endsWith('.md'));
  if (!note) throw new Error('Missing Markdown');
  return { markdown: await readFile(note, 'utf8'), paths };
}

export function registerMultipartChecks() {
  test('multipart provenance waits when video mode first starts in a navigation gap', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=1',
      bilibiliFixtureHtml()
    );
    await loadMedia(page, 'red', 42);
    await page.evaluate(() => history.pushState({}, '', '?p=2'));
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    const add = page.locator('[data-role="add-btn"]');
    await add.click();
    await expect(page.locator('[data-video-notice="switching"]')).toBeVisible();
    await expect(page.locator('.session-item-marker-time')).toHaveCount(0);
    await loadMedia(page, 'blue', 7);
    await confirmOpaqueLoad(page, 2);
    await add.click();
    await expect(page.locator('.session-item-marker-time')).toHaveText(['00:07']);
  });

  test('multipart provenance requires verification for anonymous replacements and a reload of the previous resource', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=1',
      bilibiliFixtureHtml()
    );
    await loadMedia(page, 'red', 42);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    const add = page.locator('[data-role="add-btn"]');
    await add.click();
    const marks = page.locator('.session-item-marker-time');
    await expect(marks).toHaveText(['00:42']);
    await loadMedia(page, 'red', 36);
    await confirmOpaqueLoad(page, 1);
    await add.click();
    await expect(marks).toHaveText(['00:36', '00:42']);
    await page.evaluate(() => history.pushState({}, '', '?p=2'));
    await expect(page.locator('[data-video-notice="switching"]')).toBeVisible();
    await add.click();
    await expect(marks).toHaveCount(2);
    await loadMedia(page, 'blue', 7);
    await confirmOpaqueLoad(page, 2);
    await add.click();
    await expect(marks).toHaveText(['00:36', '00:42', '00:07']);
    await page.evaluate(() => history.pushState({}, '', '?p=3'));
    await expect(page.locator('[data-video-notice="switching"]')).toBeVisible();
    await page.locator('video').evaluate(async (v: HTMLVideoElement) => {
      v.load();
      await new Promise<void>((r) => v.addEventListener('loadeddata', () => r(), { once: true }));
    });
    await add.click();
    await expect(marks).toHaveText(['00:36', '00:42', '00:07']);
    await expect(page.locator('[data-confirm-video-part]')).toContainText('P3');
    await loadMedia(page, 'red', 0);
    await confirmOpaqueLoad(page, 3);
    await add.click();
    await expect(marks).toHaveText(['00:36', '00:42', '00:07', '00:00']);
  });

  test('multipart provenance rejects a delayed intermediate load and binds only the selected content ID', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=1',
      bilibiliFixtureHtml()
    );
    await loadMedia(page, 'red', 42);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    for (const part of [2, 3]) {
      await page.evaluate((n) => history.pushState({}, '', '?p=' + n), part);
      await expect(page.locator('h2.is-current')).toHaveText('P' + part);
    }
    await loadMedia(page, 'blue', 7);
    const add = page.locator('[data-role="add-btn"]');
    await add.click();
    await expect(page.locator('[data-video-notice="switching"]')).toBeVisible();
    await expect(page.locator('.session-item-marker-time')).toHaveCount(0);
    await page.evaluate(() =>
      document
        .querySelector('main')
        ?.insertAdjacentHTML(
          'beforeend',
          '<div class="video-pod"><div class="video-pod__header"><div class="amt">（3/3）</div></div><div class="video-pod__list multip"><div class="video-pod__item" data-key="111111111"></div><div class="video-pod__item" data-key="234567890"></div><div class="video-pod__item active" data-key="123456789"></div></div></div>'
        )
    );
    for (const cid of ['234567890', '123456789']) {
      const src = BILIBILI_URL + cid + '-1-30080.m4s';
      const bytes = await readFile(
        'tests/e2e/fixtures/bili-' + (cid === '123456789' ? 'red' : 'blue') + '.webm'
      );
      await page.route(src, (r) => {
        const offset = Number(
          r
            .request()
            .headers()
            .range?.match(/^bytes=(\d+)-/u)?.[1] ?? 0
        );
        return r.fulfill({
          status: 206,
          headers: {
            'accept-ranges': 'bytes',
            'content-range': 'bytes ' + offset + '-' + (bytes.length - 1) + '/' + bytes.length
          },
          body: bytes.subarray(offset),
          contentType: 'video/webm'
        });
      });
      await page.locator('video').evaluate(async (v: HTMLVideoElement, url) => {
        v.src = url;
        await new Promise<void>((r) => v.addEventListener('loadeddata', () => r(), { once: true }));
        v.currentTime = 23;
        await new Promise<void>((r) => v.addEventListener('seeked', () => r(), { once: true }));
        if (Math.floor(v.currentTime) !== 23)
          throw new Error('Native seek did not reach 23 seconds');
      }, src);
      await add.click();
      if (cid === '234567890')
        await expect(page.locator('.session-item-marker-time')).toHaveCount(0);
    }
    await expect(page.locator('.session-item-marker-time')).toHaveText(['00:23']);
  });

  test('multipart provenance lets the user confirm an opaque replacement without assigning a stale frame', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=2',
      bilibiliFixtureHtml()
    );
    await loadMedia(page, 'red', 42);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    const add = page.locator('[data-role="add-btn"]');
    await loadMedia(page, 'red', 36);
    const confirm = page.locator('[data-confirm-video-part]');
    await expect(confirm).toContainText('P2');
    await confirm.click();
    await expect(confirm).toHaveCount(0);
    await add.click();
    await expect(page.locator('.session-item-marker-time')).toHaveText(['00:36']);
    await page.evaluate(() => history.pushState({}, '', '?p=3'));
    await expect(page.locator('[data-video-notice="switching"]')).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await add.click();
    await expect(page.locator('.session-item-marker-time')).toHaveCount(1);
    await loadMedia(page, 'blue', 7);
    await confirmOpaqueLoad(page, 3);
    await add.click();
    await expect(page.locator('.session-item-marker-time')).toHaveText(['00:36', '00:07']);
  });

  test('multipart provenance preserves the live URL for a quick note immediately after cross-part restore', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=2',
      bilibiliFixtureHtml()
    );
    await loadMedia(page, 'red', 42);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    await confirmOpaqueLoad(page, 2);
    await page.locator('[data-role="add-btn"]').click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ captureCount: 1, screenshotRefCount: 1 }]);
    const key = (await readVideoDraftEntries(extensionPage))[0].key;
    const url = BILIBILI_URL + '?p=3';
    await context.route(url, (r) =>
      r.fulfill({ contentType: 'text/html', body: bilibiliFixtureHtml() })
    );
    await page.goto(url);
    await loadMedia(page, 'blue', 7);
    await injectContentRuntime(extensionPage, tabId);
    await expandVideoPanel(page);
    await expect(page.locator('h2.is-current')).toHaveText('P3');
    await page.locator('[data-aiob-video-control-bar-button="true"]').click();
    const input = page.locator('[data-aiob-video-control-bar-note-input="true"]');
    await input.fill('third-part-note');
    await input.press('Enter');
    await expect(input).toHaveValue('third-part-note');
    await confirmOpaqueLoad(page, 3);
    await expect(input).toBeFocused();
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ key, pageUrl: BILIBILI_URL + '?p=2', captureCount: 2 }]);
    await expandVideoPanel(page);
    expect((await download(page, extensionPage, 1)).markdown).toContain(
      '[P3 0:07](' + BILIBILI_URL.slice(0, -1) + '?p=3&t=7) third-part-note'
    );
  });

  test('multipart provenance never fills an unlabelled historical request from a new playback', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL,
      bilibiliFixtureHtml()
    );
    await installVideoScreenshotProbe(extensionPage, tabId);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    await page.locator('[data-role="add-btn"]').click();
    await expect
      .poll(() => readVideoScreenshotProbe(extensionPage, tabId))
      .toMatchObject({ pendingBlobCallbacks: 1 });
    const dot = page.locator('.video-screenshot-toggle');
    await dot.click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ requestedScreenshotCount: 1, screenshotRefCount: 0 }]);
    await page.reload();
    await loadMedia(page, 'blue', 42);
    await injectContentRuntime(extensionPage, tabId);
    await expandVideoPanel(page);
    await expect(dot).toHaveAttribute('data-screenshot-state', 'requires-part');
    await page.locator('video').evaluate((v) => v.dispatchEvent(new Event('timeupdate')));
    await page.evaluate(() =>
      document
        .querySelector('main')
        ?.insertAdjacentHTML(
          'beforeend',
          '<div id="multi_page"><ul class="cur-list"><li><a href="?p=1">A</a></li><li class="on"><a href="?p=2">B</a></li></ul></div>'
        )
    );
    await expect(page.locator('.video-part-heading')).toHaveText(['P?', 'P2']);
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ requestedScreenshotCount: 1, screenshotRefCount: 0 }]);
    await dot.click();
    await expect(dot).toBeDisabled();
    expect((await download(page, extensionPage, 0)).markdown).toContain('[P? 0:42]');
  });

  test('multipart provenance joins an encoder when finish is clicked before the callback', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=2',
      bilibiliFixtureHtml()
    );
    await installVideoScreenshotProbe(extensionPage, tabId);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    await page.locator('[data-role="add-btn"]').click();
    await expect
      .poll(() => readVideoScreenshotProbe(extensionPage, tabId))
      .toMatchObject({ pendingBlobCallbacks: 1 });
    await page.locator('.video-screenshot-toggle').click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ requestedScreenshotCount: 1 }]);
    await page.evaluate(() => history.pushState({}, '', '?p=3'));
    await expect(page.locator('h2.is-current')).toHaveText('P3');
    const result = await download(page, extensionPage, 1, () =>
      releasePendingVideoScreenshotBlobs(extensionPage, tabId, 'success')
    );
    expect(result.markdown).toContain('[P2 0:42]');
    expect(result.markdown).toContain('![Screenshot]');
    await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
    await expect.poll(() => readVideoDraftEntries(extensionPage)).toEqual([]);
    expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(2);
  });

  test('multipart binding never exports the previous decoded frame under a new part', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=1',
      bilibiliFixtureHtml()
    );
    await loadMedia(page, 'red', 42);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    const add = page.locator('[data-role="add-btn"]');
    const rows = page.locator('[data-role="capture-item"]');
    const notice = page.locator('[data-video-notice="switching"]');
    await page.evaluate(() => history.pushState({}, '', '?p=2'));
    await expect(page.locator('h2.is-current')).toHaveText('P2');
    await add.click();
    await expect(notice).toBeVisible();
    const note = page.locator('[data-role="add-note-input"]');
    await note.fill('still typing');
    await note.press('Enter');
    await expect(note).toHaveValue('still typing');
    await note.fill('');
    await page.locator('[data-aiob-video-control-bar-button="true"]').click();
    const quick = page.locator('[data-aiob-video-control-bar-note-input="true"]');
    await quick.fill('quick note');
    await quick.press('Enter');
    await expect(quick).toHaveValue('quick note');
    await quick.press('Escape');
    await expect(rows).toHaveCount(0);
    await loadMedia(page, 'blue', 7);
    await add.click();
    await expect(rows).toHaveCount(0);
    await confirmOpaqueLoad(page, 2);
    await expect(notice).toHaveCount(0);
    await add.click();
    await expect(rows).toHaveCount(1);
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ captureCount: 1, screenshotRefCount: 1 }]);
    await rows.first().locator('.video-screenshot-toggle').click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ requestedScreenshotCount: 1 }]);
    await loadMedia(page, 'red', 42);
    await add.click();
    await expect(notice).toBeVisible();
    await expect(rows).toHaveCount(1);
    await page.evaluate(() => history.pushState({}, '', '?p=3'));
    // The anonymous blob was already decoded on P2. A later URL alone
    // cannot prove whether this was a quality switch or a P3 preload.
    const confirmPart = page.locator('[data-confirm-video-part]');
    await expect(confirmPart).toContainText('P3');
    await add.click();
    await expect(rows).toHaveCount(1);
    await confirmPart.click();
    await expect(notice).toHaveCount(0);
    await add.click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ captureCount: 2, screenshotRefCount: 2 }]);
    await rows.last().locator('.video-screenshot-toggle').click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ requestedScreenshotCount: 2 }]);
    const { markdown, paths } = await download(page, extensionPage, 2);
    expect(markdown).not.toContain('P2 0:42');
    for (const [label, channel] of [
      ['P2 0:07', 2],
      ['P3 0:42', 0]
    ] satisfies [string, number][]) {
      const block = markdown.split(/\n\d+\. /u).find((row) => row.startsWith('[' + label + ']'));
      const path = paths.find((file) => file.endsWith('.jpg') && block?.includes(basename(file)));
      if (!path) throw new Error('Missing attached JPEG for ' + label + ' in ' + markdown);
      const pixel = await extensionPage.evaluate(
        async (data) => {
          const frame = await createImageBitmap(
            new Blob([Uint8Array.from(atob(data), (x) => x.charCodeAt(0))], { type: 'image/jpeg' })
          );
          const ctx = new OffscreenCanvas(1, 1).getContext('2d');
          if (!ctx) throw new Error('No 2D canvas for JPEG verification');
          ctx.drawImage(frame, 0, 0, 1, 1);
          frame.close();
          return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        },
        (await readFile(path)).toString('base64')
      );
      expect(pixel[channel]).toBeGreaterThan(220);
      expect(pixel[2 - channel]).toBeLessThan(30);
    }
  });

  test('multipart binding keeps an already drawn canvas while encoding after switching', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=2',
      bilibiliFixtureHtml()
    );
    await installVideoScreenshotProbe(extensionPage, tabId);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    await page.locator('[data-role="add-btn"]').click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ captureCount: 1 }]);
    await expect
      .poll(() => readVideoScreenshotProbe(extensionPage, tabId), { timeout: 15000 })
      .toMatchObject({ pendingBlobCallbacks: 1 });
    const dot = page.locator('.video-screenshot-toggle');
    await dot.click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ requestedScreenshotCount: 1 }]);
    await page.evaluate(() => history.pushState({}, '', '?p=3'));
    await expect(page.locator('h2.is-current')).toHaveText('P3');
    await releasePendingVideoScreenshotBlobs(extensionPage, tabId, 'success');
    await expect(dot).toHaveAttribute('data-screenshot-state', 'on');
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ screenshotRefCount: 1 }]);
    expect((await download(page, extensionPage, 1)).markdown).toContain('P2 0:42');
  });

  test('multipart binding resolves an unknown timestamp only on the same play and warns the second tab', async ({
    context,
    extensionPage
  }) => {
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
    await page.locator('video').evaluate((v: HTMLVideoElement) => {
      v.currentTime = 5;
    });
    const add = page.locator('[data-role="add-btn"]');
    await add.click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ captureCount: 1 }]);
    await page.evaluate(() =>
      document
        .querySelector('main')
        ?.insertAdjacentHTML(
          'beforeend',
          '<div id="multi_page"><ul class="cur-list"><li><a href="?p=1">A</a></li><li class="on"><a href="?p=2">B</a></li></ul></div>'
        )
    );
    await expect(page.locator('.video-part-heading')).toHaveText(['P2']);
    await add.click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ captureCount: 2 }]);
    const other = await openFixturePage(context, BILIBILI_URL + '?p=3', bilibiliFixtureHtml());
    const id = await findCurrentTabId(extensionPage, other.url());
    await injectContentRuntime(extensionPage, id);
    await installDecodedClock(extensionPage, id);
    await startVideoMode(extensionPage, id);
    await expandVideoPanel(other);
    await expect(other.locator('[data-video-notice="other-tab"]')).toBeVisible();
    await expect(other.locator('[data-role="capture-item"]')).toHaveCount(0);
    await other.close();
    await page.bringToFront();
    const { markdown } = await download(page, extensionPage, 0);
    expect(markdown.match(/\[P2 0:05\]\([^)]+p=2[^)]*\)/gu)).toHaveLength(2);
  });

  test('multipart binding identifies unfinished frames and lets the user explicitly omit one', async ({
    context,
    extensionPage
  }) => {
    await prepareRecoverySession({ context, extensionPage });
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      BILIBILI_URL + '?p=2',
      bilibiliFixtureHtml()
    );
    await installDecodedClock(extensionPage, tabId);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    await page.locator('video').evaluate((v: HTMLVideoElement) => {
      v.currentTime = 5;
    });
    await page.locator('[data-role="add-btn"]').click();
    const dot = page.locator('.video-screenshot-toggle');
    await dot.click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage), { timeout: 30000 })
      .toMatchObject([{ requestedScreenshotCount: 1 }]);
    await page.evaluate(() => history.pushState({}, '', '?p=3'));
    await expect(page.locator('h2.is-current')).toHaveText('P3');
    await expect(dot).toHaveAttribute('data-screenshot-state', 'requires-part');
    await page.locator('.export-destination-row summary').click();
    await page.locator('[data-destination-id="downloads"]').click();
    await page.locator('[data-action-id="video:finish"]').click();
    await expect(page.locator('[data-session-export-notice]')).toContainText('P2 00:05');
    expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
    await dot.click();
    await expect(dot).toHaveAttribute('data-screenshot-state', 'off');
    await expect(page.locator('[data-session-export-notice]')).toHaveCount(0);
    await page.locator('[data-action-id="video:finish"]').click();
    await expect
      .poll(() =>
        extensionPage.evaluate(async () =>
          (await chrome.downloads.search({ state: 'complete' })).map((f) => f.filename)
        )
      )
      .toHaveLength(1);
  });
}
