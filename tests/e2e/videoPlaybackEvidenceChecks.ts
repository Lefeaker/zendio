import { readFile } from 'node:fs/promises';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { testWithExtension as test } from './utils/extensionFixture';
import { openFixtureWithRuntime, injectContentRuntime } from './utils/contentRuntime';
import { prepareRecoverySession } from './utils/sessionRecoveryHarness';
import {
  BILIBILI_URL,
  bilibiliFixtureHtml,
  expandVideoPanel,
  startVideoMode,
  readVideoDraftEntries
} from './utils/videoListenerScopeHarness';
import { loadMedia, download } from './videoMultipartChecks';

async function setup(context: BrowserContext, extensionPage: Page, part?: number, cold = false) {
  await prepareRecoverySession({ context, extensionPage });
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    BILIBILI_URL + (part ? '?p=' + part : ''),
    bilibiliFixtureHtml()
  );
  await loadMedia(page, 'red', 42);
  const start = async () => {
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
  };
  if (!cold) await start();
  const navigate = async (n: number) => {
    await page.evaluate((p) => history.pushState({}, '', '?p=' + p), n);
    if (!cold) await expect(page.locator('h2.is-current')).toHaveText('P' + n);
  };
  return {
    page,
    tabId,
    start,
    navigate,
    add: page.locator('[data-role="add-btn"]'),
    confirm: page.locator('[data-confirm-video-part]'),
    marks: page.locator('.session-item-marker-time')
  };
}

async function showSelection(page: Page, part: number) {
  await page.evaluate((n) => {
    const pod = document.createElement('div');
    pod.className = 'video-pod';
    pod.innerHTML =
      '<div class="video-pod__header"><div class="amt"></div></div><div class="video-pod__list multip"><div class="video-pod__item active"><span class="duration">00:46</span></div></div>';
    pod.querySelector('.amt')!.textContent = '（' + n + '/3）';
    pod.querySelector<HTMLElement>('.video-pod__item')!.dataset.key = String(n).repeat(8);
    document.querySelector('main')!.append(pod);
  }, part);
}

// Both resources can finish before the frame is decoded. Only the first
// response is appended. The other request is a preload, not playback.
async function playSegments(page: Page, ids: string[], capacity: number) {
  await page.route('https://media.bilivideo.com/**', async (route) => {
    const color = route.request().url().includes('22222222') ? 'red' : 'blue';
    await route.fulfill({
      contentType: 'video/webm',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: await readFile('tests/e2e/fixtures/bili-' + color + '.webm')
    });
  });
  return page.locator('video').evaluate(
    async (video: HTMLVideoElement, args) => {
      performance.clearResourceTimings();
      performance.setResourceTimingBufferSize(args.capacity);
      const source = new MediaSource();
      const once = (target: EventTarget, name: string) =>
        new Promise<void>((resolve) =>
          target.addEventListener(name, () => resolve(), { once: true })
        );
      const ready = once(video, 'loadeddata');
      video.src = URL.createObjectURL(source);
      await once(source, 'sourceopen');
      const observed = new Set<string>();
      const recorded = new Promise<void>((resolve) => {
        const observer = new PerformanceObserver((list) => {
          for (const item of list.getEntries())
            if (item.name.startsWith('https://media.bilivideo.com/')) observed.add(item.name);
          if (observed.size === args.ids.length) {
            observer.disconnect();
            resolve();
          }
        });
        observer.observe({ entryTypes: ['resource'] });
      });
      const responses = [];
      for (const cid of args.ids)
        responses.push(
          await (
            await fetch('https://media.bilivideo.com/path/' + cid + '-1-30080.m4s')
          ).arrayBuffer()
        );
      await recorded;
      const buffer = source.addSourceBuffer('video/webm; codecs="vp9"');
      buffer.appendBuffer(responses[0]);
      await once(buffer, 'updateend');
      source.endOfStream();
      await ready;
      video.currentTime = 7;
      await once(video, 'seeked');
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(video, 0, 0);
      const [red, , blue] = ctx.getImageData(4, 4, 1, 1).data;
      return red > blue ? 'red' : 'blue';
    },
    { ids, capacity }
  );
}

export function registerPlaybackEvidenceChecks() {
  for (const capacity of [0, 300])
    test(
      'playback evidence keeps mixed CIDs ambiguous with resource buffer ' + capacity,
      async ({ context, extensionPage }) => {
        const { page, navigate, add, marks, confirm } = await setup(context, extensionPage, 2);
        await navigate(3);
        await showSelection(page, 3);
        expect(await playSegments(page, ['22222222', '33333333'], capacity)).toBe('red');
        await add.click();
        await expect(marks).toHaveCount(0);
        await expect(confirm).toContainText('P3');
        expect(await readVideoDraftEntries(extensionPage)).toHaveLength(0);
        expect(await playSegments(page, ['33333333'], capacity)).toBe('blue');
        await expect(confirm).toHaveCount(0);
        await add.click();
        await expect(marks).toHaveText(['00:07']);
      }
    );
  test('playback evidence does not assign an early replacement to an unlisted first part', async ({
    context,
    extensionPage
  }) => {
    const { page, add, marks, navigate, confirm } = await setup(context, extensionPage, 1);
    await loadMedia(page, 'blue', 7);
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toContainText('P1');
    await navigate(2);
    await expect(confirm).toContainText('P2');
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:07']);
    const { markdown } = await download(page, extensionPage, 0);
    expect(markdown).toContain('[P2 0:07]');
    expect(markdown).not.toContain('[P1 ');
  });
  test('playback evidence does not give an old blob a new part after load()', async ({
    context,
    extensionPage
  }) => {
    const { page, add, marks, navigate, confirm } = await setup(context, extensionPage, 2);
    await navigate(3);
    const red = await page.locator('video').evaluate(async (v: HTMLVideoElement) => {
      const old = v.currentSrc;
      v.load();
      await new Promise<void>((r) => v.addEventListener('loadeddata', () => r(), { once: true }));
      v.currentTime = 42;
      await new Promise<void>((r) => v.addEventListener('seeked', () => r(), { once: true }));
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(v, 0, 0);
      return old === v.currentSrc && ctx.getImageData(1, 1, 1, 1).data[0] > 220;
    });
    expect(red).toBe(true);
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toContainText('P3');
    expect(await readVideoDraftEntries(extensionPage)).toHaveLength(0);
  });
  test('playback evidence permits verification when the load precedes both the route and startup', async ({
    context,
    extensionPage
  }) => {
    const { page, add, marks, navigate, confirm, start } = await setup(
      context,
      extensionPage,
      2,
      true
    );
    await loadMedia(page, 'blue', 7);
    await navigate(3);
    await start();
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toContainText('P3');
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:07']);
  });
  test('playback evidence refreshes a late counter and data-key before quick submit', async ({
    context,
    extensionPage
  }) => {
    const { page, navigate } = await setup(context, extensionPage, 2);
    await showSelection(page, 2);
    await navigate(3);
    expect(await playSegments(page, ['33333333'], 300)).toBe('blue');
    await expect(page.locator('[data-video-notice="switching"]')).toBeVisible();
    await page.locator('[data-aiob-video-control-bar-button]').click();
    const quick = page.locator('[data-aiob-video-control-bar-note-input]');
    await quick.fill('late counter');
    await quick.press('Enter');
    await expect(quick).toHaveValue('late counter');
    await page.evaluate(() => {
      document.querySelector('.amt')!.textContent = '（3/3）';
    });
    await quick.press('Enter');
    await expect(quick).toHaveValue('late counter');
    await expect(page.locator('[data-confirm-video-part]')).toHaveCount(0);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.video-pod__item')!.dataset.key = '33333333';
    });
    await quick.press('Enter');
    await expect(quick).toHaveCount(0);
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ captureCount: 1 }]);
    await expandVideoPanel(page);
    await expect(page.locator('.session-item-marker-time')).toHaveText(['00:07']);
  });
  test('playback evidence freezes a native JPEG once before committing the download', async ({
    context,
    extensionPage
  }) => {
    const { page, tabId, add, navigate } = await setup(context, extensionPage, 2);
    await extensionPage.evaluate(
      async (id) =>
        chrome.scripting.executeScript({
          target: { tabId: id },
          func: () => {
            const encode = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'toBlob')
              ?.value as HTMLCanvasElement['toBlob'];
            HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
              encode.call(
                this,
                (blob) => {
                  (globalThis as typeof globalThis & { releaseJpeg?: () => void }).releaseJpeg =
                    () => callback(blob);
                },
                ...args
              );
            };
          }
        }),
      tabId
    );
    await add.click();
    await expect
      .poll(() =>
        extensionPage.evaluate(
          async (id) =>
            (
              await chrome.scripting.executeScript({
                target: { tabId: id },
                func: () => 'releaseJpeg' in globalThis
              })
            )[0].result,
          tabId
        )
      )
      .toBe(true);
    await page.locator('.video-screenshot-toggle').click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ requestedScreenshotCount: 1, screenshotRefCount: 0 }]);
    await navigate(3);
    await loadMedia(page, 'blue', 7);
    const { markdown, paths } = await download(page, extensionPage, 1, async () => {
      await page
        .locator('[data-action-id="video:finish"]')
        .evaluate((button: HTMLButtonElement) => button.click());
      await extensionPage.evaluate(
        async (id) =>
          chrome.scripting.executeScript({
            target: { tabId: id },
            func: () =>
              (globalThis as typeof globalThis & { releaseJpeg: () => void }).releaseJpeg()
          }),
        tabId
      );
    });
    await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
    await expect.poll(() => readVideoDraftEntries(extensionPage)).toEqual([]);
    expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(2);
    expect(markdown).toContain('[P2 0:42]');
    const jpeg = paths.find((path) => path.endsWith('.jpg'));
    if (!jpeg) throw Error('missing JPEG');
    expect(markdown).toContain(jpeg.split('/').pop()!);
    expect((await readFile(jpeg)).readUInt16BE(0)).toBe(0xffd8);
  });
  test('playback evidence keeps manual seeking on an unmarked single video after restore', async ({
    context,
    extensionPage
  }) => {
    const { page, tabId, add, marks } = await setup(context, extensionPage);
    await add.click();
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ captureCount: 1, screenshotRefCount: 1 }]);
    await page.reload();
    await loadMedia(page, 'red', 5);
    await injectContentRuntime(extensionPage, tabId);
    await expandVideoPanel(page);
    await expect(marks).toHaveText(['00:42']);
    const time = () =>
      page.locator('video').evaluate((v: HTMLVideoElement) => Math.floor(v.currentTime));
    await marks.click();
    await expect.poll(time).toBe(42);
    await page.locator('video').evaluate((v: HTMLVideoElement) => {
      v.pause();
      v.currentTime = 5;
    });
    await page.locator('.session-notebook-toggle').click();
    await expect(page.locator('[data-video-notice="switching"]')).toHaveCount(0);
    await page.locator('.session-notebook-link').click();
    await expect.poll(time).toBe(42);
  });
}
