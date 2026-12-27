import type { PlayerScope } from '@content/video/platforms/bilibiliMedia';
import { basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { testWithExtension as test } from './utils/extensionFixture';
import { openFixtureWithRuntime, injectContentRuntime } from './utils/contentRuntime';
import { prepareRecoverySession } from './utils/sessionRecoveryHarness';
import {
  BILIBILI_URL,
  YOUTUBE_URL,
  youtubeFixtureHtml,
  bilibiliFixtureHtml,
  expandVideoPanel,
  installDecodedClock,
  loadMedia,
  startVideoMode,
  readVideoDraftEntries
} from './utils/videoListenerScopeHarness';
import { installDelayedVideoDraftStorageWrites } from './videoListenerScope.bilibili.browser.test';
import { download } from './videoMultipartChecks';

interface PlaybackFixtureWindow extends Window {
  player?: unknown;
  __INITIAL_STATE__?: unknown;
  waitForPrimary?: () => Promise<void>;
  releaseFirst?: () => void;
  delayedFrame?: () => void;
  releaseJpeg?: () => void;
}

interface FixtureVideo extends HTMLVideoElement {
  media?: MediaSource;
}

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
    const counter = pod.querySelector('.amt');
    const item = pod.querySelector<HTMLElement>('.video-pod__item');
    const main = document.querySelector('main');
    if (!main || !counter || !item) throw new Error('Incomplete part selection fixture');
    counter.textContent = '（' + n + '/3）';
    item.dataset.key = String(n).repeat(8);
    main.append(pod);
  }, part);
}

type SegmentOrder =
  | 'normal'
  | 'hold-first'
  | 'overlap'
  | 'cached'
  | 'timeline'
  | 'reuse'
  | 'prefetched'
  | 'detached';

// Both resources can finish before the frame is decoded. Only the first
// response is appended. The other request is a preload, not playback.
async function playSegments(
  page: Page,
  ids: string[],
  capacity: number,
  order: SegmentOrder = 'normal',
  time = 7
) {
  let release!: () => void;
  const preloadStarted = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const primaryStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  if (order === 'overlap') await page.exposeFunction('waitForPrimary', () => primaryStarted);
  await page.route('https://media.bilivideo.com/**', async (route) => {
    const color = route.request().url().includes('22222222') ? 'red' : 'blue';
    if (order === 'overlap' && color === 'red') {
      started();
      await preloadStarted;
    } else release();
    await route.fulfill({
      contentType: 'video/webm',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: await readFile('tests/e2e/fixtures/bili-' + color + '.webm')
    });
  });
  return page.locator('video').evaluate(
    async (video: HTMLVideoElement, args) => {
      const player: FixtureVideo = video;
      const prefetched = args.order === 'prefetched' || args.order === 'detached';
      const reuse = args.order === 'reuse' || prefetched;
      if (!reuse) {
        performance.clearResourceTimings();
        performance.setResourceTimingBufferSize(args.capacity);
      }
      const source = reuse ? player.media : new MediaSource();
      if (!source) throw new Error('No MediaSource to reuse');
      player.media = source;
      const once = (target: EventTarget, name: string) =>
        new Promise<void>((resolve) =>
          target.addEventListener(name, () => resolve(), { once: true })
        );
      const ready = reuse ? undefined : once(video, 'loadeddata');
      const nextFrame = () =>
        new Promise<VideoFrameCallbackMetadata>((resolve) =>
          video.requestVideoFrameCallback((_, metadata) => resolve(metadata))
        );
      const normal = args.order === 'normal' || args.order === 'hold-first';
      const displayed = normal ? nextFrame() : undefined;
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
      const request = async (cid: string) =>
        (await fetch('https://media.bilivideo.com/path/' + cid + '-1-30080.m4s')).arrayBuffer();
      // Vary when the decoder's bytes are fetched independently of the
      // target preload. Never feed the preload to appendBuffer.
      const early = normal || args.order === 'reuse' ? undefined : request(args.ids[0]);
      if (args.order === 'overlap') {
        const win: PlaybackFixtureWindow = window;
        if (!win.waitForPrimary) throw new Error('Missing primary segment barrier');
        await win.waitForPrimary();
      }
      if (args.order === 'cached' || args.order === 'timeline') await early;
      // No segment fetch or resource observer callback during the empty buffer.
      if (prefetched) {
        await early;
        await recorded;
      }
      const parent = args.order === 'detached' ? video.parentNode : null;
      if (parent) video.remove();
      if (reuse) {
        const old = source.sourceBuffers[0];
        old.remove(0, source.duration);
        await once(old, 'updateend');
      } else {
        video.src = URL.createObjectURL(source);
        await once(source, 'sourceopen');
      }
      const [bytes] = await Promise.all([
        early ?? request(args.ids[0]),
        ...args.ids.slice(1).map(request)
      ]);
      await recorded;
      const buffer = reuse
        ? source.sourceBuffers[0]
        : source.addSourceBuffer('video/webm; codecs="vp9"');
      buffer.appendBuffer(bytes);
      await once(buffer, 'updateend');
      // The player can advertise P3's timeline without appending any of
      // P3's bytes. The red 46-second buffer still supplies the actual frame.
      if (args.order === 'timeline') source.duration = 49;
      else source.endOfStream();
      await ready;
      const first = await displayed;
      const playable = parent ? once(video, 'canplay') : undefined;
      // Only the held-callback test requires an independent witness for the
      // target. Normal loads must work without any extra page subscription.
      const target = args.order === 'hold-first' ? nextFrame() : undefined;
      const seeked = once(video, 'seeked');
      video.currentTime = args.time;
      await seeked;
      if (first && target) {
        const frame = await target;
        if (frame.mediaTime !== args.time || frame.presentedFrames <= first.presentedFrames)
          throw new Error('Missing newly presented fixture frame at ' + args.time);
      }
      if (parent) {
        await playable;
        parent.prepend(video);
      }
      if (args.order === 'timeline' && (video.duration !== 49 || video.buffered.end(0) !== 46))
        throw new Error('Expected a 46-second buffer on a 49-second timeline');
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx) throw new Error('No 2D canvas for pixel verification');
      ctx.drawImage(video, 0, 0);
      const [red, , blue] = ctx.getImageData(4, 4, 1, 1).data;
      return red > blue ? 'red' : 'blue';
    },
    { ids, capacity, order, time }
  );
}

async function completeSelection(page: Page, part: number, lastDuration = '00:46') {
  await page.locator('.video-pod').evaluateAll((nodes) => nodes.forEach((node) => node.remove()));
  await showSelection(page, part);
  await page.locator('.video-pod__list').evaluate(
    (list, args) => {
      const item = list.firstElementChild;
      if (!item) throw new Error('Missing template episode');
      list.replaceChildren(
        ...['00:55', '00:46', args.lastDuration].map((duration, i) => {
          const row = item.cloneNode(true);
          if (!(row instanceof HTMLElement)) throw new Error('Invalid cloned episode');
          const label = row.querySelector('.duration');
          if (!label) throw new Error('Missing episode duration');
          row.classList.toggle('active', i + 1 === args.part);
          row.dataset.key = String(i + 1).repeat(8);
          label.textContent = duration;
          return row;
        })
      );
    },
    { part, lastDuration }
  );
}

async function expectScreenshot(
  extensionPage: Page,
  paths: string[],
  markdown: string,
  channel: 0 | 2 = 2
) {
  const jpg = paths.find((p) => p.endsWith('.jpg'));
  if (!jpg) throw new Error('Missing exported JPEG');
  expect(markdown).toContain(basename(jpg));
  const pixel = await extensionPage.evaluate(
    async (data) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(data), (s) => s.charCodeAt(0))], {
          type: 'image/jpeg'
        })
      );
      const c = new OffscreenCanvas(1, 1).getContext('2d');
      if (!c) throw new Error('No 2D canvas for pixel verification');
      c.drawImage(bitmap, 0, 0, 1, 1);
      bitmap.close();
      return [...c.getImageData(0, 0, 1, 1).data];
    },
    (await readFile(jpg)).toString('base64')
  );
  expect(pixel[channel]).toBeGreaterThan(220);
}

// Expose only the same read-only getters as the desktop player. The tests
// still have to load and decode real bytes on the actual player element.
async function playerFixture(page: Page, part: number, fault = '') {
  await completeSelection(page, part);
  await page.evaluate(
    ({ part, fault }) => {
      const win: PlaybackFixtureWindow = window;
      const bvid = 'BV1browser';
      const pages = [1, 2, 3].map((page) => ({ page, cid: Number(String(page).repeat(8)) }));
      if (fault === 'duplicate') pages[0].cid = pages[part - 1].cid;
      const cid = String(part).repeat(8);
      win.__INITIAL_STATE__ = {
        videoData: { bvid: fault === 'bv' ? 'BV1other1234' : bvid, pages }
      };
      if (fault === 'forged') {
        window.addEventListener(
          'zendio:bili-query',
          (event) => {
            event.target?.dispatchEvent(
              new CustomEvent('zendio:bili-identity', { detail: 'BV1browser:2:22222222:1' })
            );
          },
          true
        );
      }
      win.player = {
        mediaElement: () =>
          fault === 'node' ? document.createElement('video') : document.querySelector('video'),
        getManifest: () => {
          if (fault === 'throw') throw Error('fixture');
          return { bvid, p: part, cid };
        },
        getMediaInfo: () => ({
          playUrl:
            fault === 'empty' || !document.querySelector('video')?.readyState
              ? '-'
              : (fault === 'host' ? 'https://example.com/' : 'https://media.bilivideo.com/path/') +
                (fault === 'media' ? '11111111' : cid) +
                '-1-30080.m4s?test=fixture' +
                (fault === 'mixed' ? ' https://media.bilivideo.com/path/33333333-1-30080.m4s' : '')
        })
      };
    },
    { part, fault }
  );
}

// Let the browser decode and draw normally, but keep the real JPEG
// callback outstanding so a reload leaves a genuine pending screenshot.
async function holdPendingScreenshot(page: Page, extensionPage: Page, tabId: number) {
  const add = page.locator('[data-role="add-btn"]');
  await extensionPage.evaluate(
    async (id) =>
      chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => {
          const win: PlaybackFixtureWindow = window;
          const encode = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'toBlob')
            ?.value as HTMLCanvasElement['toBlob'];
          HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
            encode.call(
              this,
              (blob) => {
                win.releaseJpeg = () => callback(blob);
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
}

// Failure-only snapshot. Never query the player or arm another frame while
// diagnosing a missing presentation. Keep media URLs and page data out of CI.
async function expectAutomaticPart(page: Page, extensionPage: Page, tabId: number) {
  const notice = page.locator('[data-video-notice="switching"]');
  try {
    await expect(notice).toHaveCount(0);
  } catch (error) {
    const state = await extensionPage
      .evaluate(async (id) => {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId: id },
          func: () => {
            const video = document.querySelector('video');
            const scope: PlayerScope = window;
            const bridge = scope.__zendioBiliFrame;
            const load = video && bridge?.loads.get(video);
            return {
              visible: document.visibilityState,
              focused: document.hasFocus(),
              readyState: video?.readyState,
              time: video?.currentTime,
              seeking: video?.seeking,
              bridge: Boolean(bridge),
              load: Boolean(load),
              reused: Boolean(load?.reused),
              seekPending: Boolean(load?.seekPending),
              player: Boolean(load?.player),
              framePending: load?.player?.callback !== undefined,
              presented: load?.player?.presented
            };
          }
        });
        return result.result;
      }, tabId)
      .catch(() => null);
    const confirmation = await notice
      .locator('[data-confirm-video-part]')
      .count()
      .catch(() => null);
    console.warn('[video] Automatic part check failed', JSON.stringify({ state, confirmation }));
    throw error;
  }
}

export function registerPlaybackEvidenceChecks() {
  test('player evidence holds a restored pending screenshot through timeupdate before seeked', async ({
    context,
    extensionPage
  }) => {
    const { page, tabId, marks, confirm } = await setup(context, extensionPage, 2);
    await playerFixture(page, 2);
    expect(await playSegments(page, ['22222222'], 0, 'normal', 7)).toBe('red');
    await expectAutomaticPart(page, extensionPage, tabId);
    await holdPendingScreenshot(page, extensionPage, tabId);
    await page.reload();
    await playerFixture(page, 2);
    expect(await playSegments(page, ['22222222'], 0, 'normal', 42)).toBe('red');
    await injectContentRuntime(extensionPage, tabId);
    await expandVideoPanel(page);
    await expect(marks).toHaveText(['00:07']);
    const dot = page.locator('.video-screenshot-toggle');
    await expect(dot).toHaveAttribute('data-screenshot-state', 'pending');
    // The main player still says P2. Chromium can fire timeupdate with
    // seeking already false before seeked invalidates the P2 binding.
    expect(await playSegments(page, ['33333333'], 0, 'prefetched', 7)).toBe('blue');
    await expect(confirm).toContainText('P2');
    await expect(dot).toHaveAttribute('data-screenshot-state', 'pending');
    expect(await readVideoDraftEntries(extensionPage)).toMatchObject([
      { captureCount: 1, requestedScreenshotCount: 1, screenshotRefCount: 0 }
    ]);
    expect(await playSegments(page, ['22222222'], 0, 'normal', 7)).toBe('red');
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ captureCount: 1, requestedScreenshotCount: 1, screenshotRefCount: 1 }]);
    const { paths, markdown } = await download(page, extensionPage, 1);
    expect(markdown).toContain('[P2 0:07]');
    await expectScreenshot(extensionPage, paths, markdown, 0);
    await expect.poll(() => readVideoDraftEntries(extensionPage)).toEqual([]);
  });

  test('player evidence completes an unbuffered seek while detached', async ({
    context,
    extensionPage
  }) => {
    const { page, start, add, marks, confirm } = await setup(context, extensionPage, 2, true);
    await playerFixture(page, 2);
    expect(await playSegments(page, ['22222222'], 0, 'normal', 42)).toBe('red');
    await page.locator('video').evaluate(async (video: HTMLVideoElement) => {
      const player: FixtureVideo = video;
      const source = player.media;
      if (!source) throw new Error('Missing source before seek');
      const buffer = source.sourceBuffers[0];
      const once = (target: EventTarget, name: string) =>
        new Promise<void>((resolve) =>
          target.addEventListener(name, () => resolve(), { once: true })
        );
      buffer.remove(0, 20);
      await once(buffer, 'updateend');
      video.currentTime = 7;
      await once(video, 'seeking');
      const parent = video.parentNode;
      if (!parent) throw new Error('Player already detached');
      video.remove();
      const done = once(video, 'seeked');
      const response = await fetch('https://media.bilivideo.com/path/22222222-1-30080.m4s');
      buffer.appendBuffer(await response.arrayBuffer());
      await once(buffer, 'updateend');
      source.endOfStream();
      await done;
      parent.prepend(video);
    });
    await start();
    await expect(confirm).toHaveCount(0);
    await add.click();
    await expect(marks).toHaveText(['00:07']);
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ captureCount: 1 }]);
  });

  // The panel may miss the entire replacement, including a seek while
  // the player is detached. Its getters still describe the previous part.
  for (const [capacity, order] of [
    [0, 'prefetched'],
    [0, 'reuse'],
    [0, 'detached'],
    [300, 'prefetched']
  ] satisfies [number, SegmentOrder][]) {
    test(
      'player evidence expires before panel startup with resource capacity ' +
        capacity +
        ' ' +
        order,
      async ({ context, extensionPage }) => {
        const { page, add, marks, confirm, start } = await setup(context, extensionPage, 2, true);
        await playerFixture(page, 2);
        expect(await playSegments(page, ['22222222'], capacity, 'normal', 42)).toBe('red');
        if (capacity) {
          await page.route('https://www.bilibili.com/fill/**', (r) => r.fulfill({ body: 'x' }));
          await page.evaluate(async (n) => {
            for (let i = 0; i < n; i += 20)
              await Promise.all(
                Array.from({ length: 20 }, (_, j) =>
                  fetch('/fill/' + (i + j)).then((r) => r.text())
                )
              );
          }, capacity);
          await expect
            .poll(() => page.evaluate(() => performance.getEntriesByType('resource').length))
            .toBe(capacity);
        }
        expect(await playSegments(page, ['33333333'], capacity, order)).toBe('blue');
        expect(
          await page.evaluate(() =>
            performance
              .getEntriesByType('resource')
              .some((e) => e.name.includes('33333333-1-30080'))
          )
        ).toBe(false);
        await start();
        await add.click();
        await expect(marks).toHaveCount(0);
        expect(await readVideoDraftEntries(extensionPage)).toEqual([]);
        await playerFixture(page, 3);
        await page.evaluate(() => history.pushState({}, '', '?p=3'));
        await expect(confirm).toContainText('P3');
        await confirm.click();
        await add.click();
        await expect(marks).toHaveText(['00:07']);
        await page.locator('.video-screenshot-toggle').click();
        await expect
          .poll(() => readVideoDraftEntries(extensionPage))
          .toMatchObject([{ captureCount: 1, screenshotRefCount: 1 }]);
        const { markdown, paths } = await download(page, extensionPage, 1);
        expect(markdown).toContain('[P3 0:07]');
        expect(markdown).not.toContain('[P2 ');
        await expectScreenshot(extensionPage, paths, markdown);
      }
    );
  }

  test('player evidence distinguishes an empty video from decoded time zero', async ({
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
    await playerFixture(page, 2);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    const add = page.locator('[data-role="add-btn"]');
    const marks = page.locator('.session-item-marker-time');
    await expect(page.locator('video')).toHaveJSProperty('readyState', 0);
    await add.click();
    await expect(marks).toHaveCount(0);
    expect(await readVideoDraftEntries(extensionPage)).toEqual([]);
    expect(await playSegments(page, ['22222222'], 300, 'normal', 0)).toBe('red');
    await expect(page.locator('[data-video-notice="switching"]')).toHaveCount(0);
    await add.click();
    await expect(marks).toHaveText(['00:00']);
    await expect
      .poll(() => readVideoDraftEntries(extensionPage))
      .toMatchObject([{ captureCount: 1 }]);
  });

  test('player evidence captures equal-length parts at the same second without confirmation', async ({
    context,
    extensionPage
  }) => {
    const { page, tabId, navigate, marks, add, confirm } = await setup(context, extensionPage, 2);
    for (const part of [2, 3]) {
      if (part === 3) await navigate(3);
      await playerFixture(page, part);
      expect(await playSegments(page, [String(part).repeat(8)], 300)).toBe(
        part === 2 ? 'red' : 'blue'
      );
      await expectAutomaticPart(page, extensionPage, tabId);
      await expect(confirm).toHaveCount(0);
      await add.click();
      await expect(marks).toHaveCount(part - 1);
      await page.locator('.video-screenshot-toggle').last().click();
      await expect
        .poll(() => readVideoDraftEntries(extensionPage))
        .toMatchObject([
          {
            captureCount: part - 1,
            screenshotRefCount: part - 1,
            requestedScreenshotCount: part - 1
          }
        ]);
    }
    await expect(marks).toHaveText(['00:07', '00:07']);
    const { markdown, paths } = await download(page, extensionPage, 2);
    for (const [n, channel] of [
      [2, 0],
      [3, 2]
    ] satisfies [number, 0 | 2][]) {
      const row = markdown.split(/\n\d+\. /u).find((item) => item.startsWith('[P' + n + ' 0:07]'));
      const jpg = paths.find((p) => p.endsWith('.jpg') && row?.includes(basename(p)));
      if (!jpg) throw Error('missing P' + n + ' screenshot');
      await expectScreenshot(extensionPage, [jpg], markdown, channel);
    }
    await expect.poll(() => readVideoDraftEntries(extensionPage)).toEqual([]);
  });

  test('player evidence denies a changed manifest before a new source and rejects reused frames', async ({
    context,
    extensionPage
  }) => {
    const { page, tabId, navigate, marks, add, confirm } = await setup(context, extensionPage, 2);
    await playerFixture(page, 2);
    await playSegments(page, ['22222222'], 300);
    await expectAutomaticPart(page, extensionPage, tabId);
    await playerFixture(page, 3);
    await add.click();
    await expect(marks).toHaveCount(0);
    await navigate(3);
    await add.click();
    await expect(marks).toHaveCount(0);
    expect(await playSegments(page, ['33333333'], 300, 'prefetched')).toBe('blue');
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toContainText('P3');
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:07']);
  });

  for (const fault of [
    'duplicate',
    'bv',
    'node',
    'throw',
    'media',
    'host',
    'mixed',
    'forged',
    'empty'
  ])
    test(
      'player evidence refuses ' + fault + ' on a fresh load',
      async ({ context, extensionPage }) => {
        const { page, add, marks } = await setup(context, extensionPage, 2);
        await playerFixture(page, 2, fault);
        await playSegments(page, ['22222222'], 300);
        await add.click();
        await expect(marks).toHaveCount(0);
        expect(await readVideoDraftEntries(extensionPage)).toHaveLength(0);
      }
    );

  test('player evidence supersedes the initial frame request on an immediate seek', async ({
    context,
    extensionPage
  }) => {
    const { page, tabId, marks, add, confirm } = await setup(context, extensionPage, 2);
    await playerFixture(page, 2);
    // Hold only the isolated world's first callback, not the decoder or
    // the page's own frame callback. The next frame must be a real one.
    await extensionPage.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => {
          const win: PlaybackFixtureWindow = window;
          const v = document.querySelector('video');
          if (!v) throw new Error('Missing player');
          const request = v.requestVideoFrameCallback.bind(v);
          v.requestVideoFrameCallback = (callback) => {
            v.requestVideoFrameCallback = request;
            return request((now, meta) => {
              win.releaseFirst = () => callback(now, meta);
            });
          };
        }
      });
    }, tabId);
    expect(await playSegments(page, ['22222222'], 300, 'hold-first', 7)).toBe('red');
    await extensionPage.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => {
          const win: PlaybackFixtureWindow = window;
          if (!win.releaseFirst) throw new Error('Missing first frame callback');
          win.releaseFirst();
        }
      });
    }, tabId);
    await expectAutomaticPart(page, extensionPage, tabId);
    await expect(confirm).toHaveCount(0);
    await add.click();
    await expect(marks).toHaveText(['00:07']);
  });

  test('player evidence ignores an old frame callback while paused without moving the player', async ({
    context,
    extensionPage
  }) => {
    const { page, tabId, add, marks, confirm, navigate } = await setup(context, extensionPage, 2);
    await extensionPage.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => {
          const win: PlaybackFixtureWindow = window;
          HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
            win.delayedFrame ??= () =>
              callback(performance.now(), {
                mediaTime: this.currentTime
              } as VideoFrameCallbackMetadata);
            return 19;
          };
          HTMLVideoElement.prototype.cancelVideoFrameCallback = () => undefined;
        }
      });
    }, tabId);
    await playerFixture(page, 2);
    await playSegments(page, ['22222222'], 300);
    await expect(confirm).toContainText('P2');
    const stale = await confirm.elementHandle();
    if (!stale) throw new Error('Missing confirmation button');
    await navigate(3);
    await playerFixture(page, 3);
    await playSegments(page, ['33333333'], 300);
    await extensionPage.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => {
          const win: PlaybackFixtureWindow = window;
          if (!win.delayedFrame) throw new Error('Missing delayedFrame callback');
          win.delayedFrame();
        }
      });
    }, tabId);
    await stale.evaluate((node) => {
      if (!(node instanceof HTMLButtonElement)) throw new Error('Expected a confirmation button');
      node.click();
    });
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toContainText('P3');
    expect(
      await page.locator('video').evaluate((v: HTMLVideoElement) => [v.paused, v.currentTime])
    ).toEqual([true, 7]);
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:07']);
  });

  for (const yt of [false, true])
    test(
      'session ownership waits for a pending write on ' + (yt ? 'YouTube' : 'Bilibili'),
      async ({ context, extensionPage }) => {
        await prepareRecoverySession({ context, extensionPage });
        const { page } = await openFixtureWithRuntime(
          context,
          extensionPage,
          yt ? YOUTUBE_URL : BILIBILI_URL,
          yt ? youtubeFixtureHtml() : bilibiliFixtureHtml()
        );
        await loadMedia(page, 'red', 42);
        const trigger = page.locator('[data-aiob-video-control-bar-button]');
        const input = page.locator('[data-aiob-video-control-bar-note-input]');
        const confirm = page.locator('[data-confirm-video-part]');
        await trigger.click();
        await page
          .locator(
            '[data-aiob-video-control-bar-popover] [data-preference="captureScreenshotEnabled"]'
          )
          .uncheck();
        await input.fill('note-for-A');
        const gate = await installDelayedVideoDraftStorageWrites(
          context,
          extensionPage,
          'note-for-A'
        );
        try {
          await input.press('Enter');
          await expect.poll(gate.readDelayedWriteCount).toBeGreaterThan(0);
          await page.evaluate((yt) => {
            history.pushState({}, '', yt ? '/watch?v=otherVid098' : '/video/BV1other1234/?p=2');
            if (yt) document.dispatchEvent(new Event('yt-navigate-finish'));
          }, yt);
          await loadMedia(page, 'blue', 7);
          await trigger.click();
          await input.fill('note-for-B');
          await input.press('Enter');
          await expect(input).toHaveValue('note-for-B');
        } finally {
          await gate.release();
        }
        if (!yt) {
          await expect(confirm).toContainText('P2');
          await expect(confirm).toBeVisible();
          await confirm.click();
          await expect(input).toBeFocused();
        }
        await expect(page.locator('.session-item-marker-time')).toHaveCount(0);
        await expect(input).toHaveValue('note-for-B');
        await input.press('Enter');
        await expect(input).toHaveCount(0);
        await expandVideoPanel(page);
        const { markdown } = await download(page, extensionPage, 0);
        expect(markdown).toContain(yt ? 'otherVid098' : 'BV1other1234');
        expect(markdown.match(/note-for-B/gu)).toHaveLength(1);
        expect(markdown).not.toContain('note-for-A');
        expect(markdown).not.toContain(yt ? 'browserListenerScope' : 'BV1browser');
        await expect
          .poll(() => readVideoDraftEntries(extensionPage))
          .toMatchObject([{ captureCount: 1, pageUrl: yt ? YOUTUBE_URL : BILIBILI_URL }]);
      }
    );

  for (const pending of [false, true])
    test(
      'session ownership waits for a late selection pending=' + pending,
      async ({ context, extensionPage }) => {
        await prepareRecoverySession({ context, extensionPage });
        const { page, tabId } = await openFixtureWithRuntime(
          context,
          extensionPage,
          BILIBILI_URL + '?p=3',
          bilibiliFixtureHtml()
        );
        const add = page.locator('[data-role="add-btn"]');
        if (pending) {
          await installDecodedClock(extensionPage, tabId);
          await startVideoMode(extensionPage, tabId);
          await expandVideoPanel(page);
          await page.locator('video').evaluate((v: HTMLVideoElement) => {
            v.currentTime = 7;
          });
          await add.click();
          await page.locator('.video-screenshot-toggle').click();
          await expect
            .poll(() => readVideoDraftEntries(extensionPage))
            .toMatchObject([{ requestedScreenshotCount: 1, screenshotRefCount: 0 }]);
          await page.reload();
        }
        expect(
          await playSegments(page, ['22222222', '33333333'], pending ? 0 : 300, 'timeline')
        ).toBe('red');
        if (pending) await injectContentRuntime(extensionPage, tabId);
        else await startVideoMode(extensionPage, tabId);
        await expandVideoPanel(page);
        await completeSelection(page, 3, '00:49');
        if (!pending) await add.click();
        await expect(page.locator('[data-confirm-video-part]')).toContainText('P3');
        await expect(page.locator('.session-item-marker-time')).toHaveCount(pending ? 1 : 0);
        if (pending)
          expect(await readVideoDraftEntries(extensionPage)).toMatchObject([
            { requestedScreenshotCount: 1, screenshotRefCount: 0 }
          ]);
        else expect(await readVideoDraftEntries(extensionPage)).toHaveLength(0);
      }
    );

  test('session ownership rechecks a single video when a multipart list arrives', async ({
    context,
    extensionPage
  }) => {
    const { page, add, marks, confirm } = await setup(context, extensionPage);
    await completeSelection(page, 1);
    await page
      .locator('.video-pod__item')
      .first()
      .locator('.duration')
      .evaluate((el) => {
        el.textContent = '00:46';
      });
    await add.click();
    await expect(confirm).toContainText('P1');
    await expect(marks).toHaveCount(0);
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:42']);
  });

  for (const order of ['reuse', 'prefetched'] satisfies SegmentOrder[])
    test(
      'session ownership invalidates an in-place replacement before the route catches up: ' + order,
      async ({ context, extensionPage }) => {
        const { page, add, marks, confirm, navigate } = await setup(context, extensionPage, 2);
        await completeSelection(page, 2);
        expect(await playSegments(page, ['22222222'], 300, 'normal', 42)).toBe('red');
        await expect(confirm).toContainText('P2');
        await confirm.click();
        await page.locator('video').evaluate(async (v: HTMLVideoElement) => {
          v.currentTime = 22;
          await new Promise<void>((r) => v.addEventListener('seeked', () => r(), { once: true }));
        });
        await expect(confirm).toHaveCount(0);
        expect(await playSegments(page, ['33333333'], 300, order)).toBe('blue');
        await add.click();
        await expect(marks).toHaveCount(0);
        expect(await readVideoDraftEntries(extensionPage)).toHaveLength(0);
        await navigate(3);
        // The counter can lead the last text update in the active row.
        await completeSelection(page, 3, '00:49');
        await expect(confirm).toHaveCount(0);
        await page.locator('.video-pod__item.active .duration').evaluate((el) => {
          el.textContent = '00:46';
        });
        await expect(confirm).toContainText('P3');
        await confirm.click();
        await add.click();
        await expect(marks).toHaveText(['00:07']);
        await page.locator('.video-screenshot-toggle').click();
        await expect
          .poll(() => readVideoDraftEntries(extensionPage))
          .toMatchObject([{ captureCount: 1, screenshotRefCount: 1, requestedScreenshotCount: 1 }]);
        const { markdown, paths } = await download(page, extensionPage, 1);
        await expectScreenshot(extensionPage, paths, markdown);
        expect(markdown).toContain('[P3 0:07]');
        expect(markdown).not.toContain('[P2 ');
      }
    );

  for (const site of ['bilibili', 'youtube'])
    for (const open of [false, true])
      test(
        'SPA quick note isolates ' + site + ' with open=' + open,
        async ({ context, extensionPage }) => {
          await prepareRecoverySession({ context, extensionPage });
          const yt = site === 'youtube';
          const first = yt ? YOUTUBE_URL : BILIBILI_URL + '?p=2';
          const second = yt ? '/watch?v=otherVid098' : '/video/BV1other1234/?p=2';
          const { page } = await openFixtureWithRuntime(
            context,
            extensionPage,
            first,
            yt ? youtubeFixtureHtml() : bilibiliFixtureHtml()
          );
          await loadMedia(page, 'red', 42);
          const trigger = page.locator('[data-aiob-video-control-bar-button]');
          const input = page.locator('[data-aiob-video-control-bar-note-input]');
          const navigate = async (url: string) =>
            page.evaluate(
              ({ url, yt }) => {
                history.pushState({}, '', url);
                if (yt) document.dispatchEvent(new Event('yt-navigate-finish'));
              },
              { url, yt }
            );
          await trigger.click();
          await input.fill('note-for-A');
          if (!open) await input.press('Escape');
          await navigate(second);
          await loadMedia(page, 'blue', 7);
          expect(await input.count()).toBe(0);
          await trigger.click();
          expect(await input.inputValue()).toBe('');
          await input.fill('note-for-B');
          await input.press('Escape');
          await navigate(yt ? first : BILIBILI_URL + '?p=3');
          await trigger.click();
          await expect(input).toHaveValue('note-for-A');
          await input.press('Escape');
          await navigate(second);
          await loadMedia(page, 'blue', 7);
          await trigger.click();
          await expect(input).toHaveValue('note-for-B');
          await input.press('Enter');
          if (!yt) {
            const confirm = page.locator('[data-confirm-video-part]');
            await expect(confirm).toContainText('P2');
            await confirm.click();
            await expect(input).toBeFocused();
            await expect(input).toHaveValue('note-for-B');
            await input.press('Enter');
          }
          await expect(input).toHaveCount(0);
          await expandVideoPanel(page);
          const { markdown } = await download(page, extensionPage, 1);
          expect(markdown).toContain('note-for-B');
          expect(markdown).not.toContain('note-for-A');
          expect(markdown).toContain(yt ? 'otherVid098' : 'BV1other1234');
        }
      );

  test('reused MediaSource can move on from an unconfirmed part', async ({
    context,
    extensionPage
  }) => {
    const { page, navigate, add, marks, confirm } = await setup(context, extensionPage, 2);
    await completeSelection(page, 2);
    expect(await playSegments(page, ['22222222'], 300, 'normal', 42)).toBe('red');
    await expect(confirm).toContainText('P2');
    const old = await confirm.elementHandle();
    if (!old) throw new Error('Missing confirmation button');
    await navigate(3);
    await completeSelection(page, 3);
    expect(await playSegments(page, ['33333333'], 300, 'reuse')).toBe('blue');
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toContainText('P3');
    await old.evaluate((node) => {
      if (!(node instanceof HTMLButtonElement)) throw new Error('Expected a confirmation button');
      node.click();
    });
    await expect(confirm).toContainText('P3');
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:07']);
  });

  test('reused MediaSource requires fresh confirmation after an in-place part switch', async ({
    context,
    extensionPage
  }) => {
    const { page, navigate, add, marks, confirm } = await setup(context, extensionPage, 2);
    await completeSelection(page, 2);
    expect(await playSegments(page, ['22222222'], 300, 'normal', 42)).toBe('red');
    await expect(confirm).toContainText('P2');
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:42']);
    const video = page.locator('video');
    const src = await video.evaluate((v: HTMLVideoElement) => v.currentSrc);
    await navigate(3);
    await completeSelection(page, 3);
    await add.click();
    await expect(confirm).toHaveCount(0);
    expect(await playSegments(page, ['33333333'], 300, 'reuse')).toBe('blue');
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentSrc)).toBe(src);
    await add.click();
    await expect(marks).toHaveText(['00:42']);
    await expect(confirm).toContainText('P3');
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:42', '00:07']);
    const { markdown } = await download(page, extensionPage, 0);
    expect(markdown).toContain('[P3 0:07]');
    expect(markdown).toContain('[P2 0:42]');
  });

  for (const order of ['overlap', 'cached', 'timeline'] satisfies SegmentOrder[])
    for (const capacity of [0, 300]) {
      test(
        'media ownership rejects ' + order + ' bytes across loadstart with buffer ' + capacity,
        async ({ context, extensionPage }) => {
          const { page, navigate, add, marks, confirm } = await setup(context, extensionPage, 2);
          await navigate(3);
          if (order === 'overlap') await showSelection(page, 3);
          else await completeSelection(page, 3, order === 'timeline' ? '00:49' : '00:46');
          expect(await playSegments(page, ['22222222', '33333333'], capacity, order)).toBe('red');
          await add.click();
          await expect(confirm).toContainText('P3');
          await expect(marks).toHaveCount(0);
          expect(await readVideoDraftEntries(extensionPage)).toHaveLength(0);
        }
      );
    }
  for (const order of ['overlap', 'timeline'] satisfies SegmentOrder[])
    for (const capacity of [0, 300])
      test(
        'media ownership protects a pending row across loadstart with buffer ' +
          capacity +
          ' ' +
          order,
        async ({ context, extensionPage }) => {
          await prepareRecoverySession({ context, extensionPage });
          const { page, tabId } = await openFixtureWithRuntime(
            context,
            extensionPage,
            BILIBILI_URL + '?p=3',
            bilibiliFixtureHtml()
          );
          await installDecodedClock(extensionPage, tabId);
          await startVideoMode(extensionPage, tabId);
          await expandVideoPanel(page);
          await page.locator('video').evaluate((v: HTMLVideoElement) => {
            v.currentTime = 7;
          });
          await page.locator('[data-role="add-btn"]').click();
          const dot = page.locator('.video-screenshot-toggle');
          await dot.click();
          await expect
            .poll(() => readVideoDraftEntries(extensionPage))
            .toMatchObject([{ requestedScreenshotCount: 1, screenshotRefCount: 0 }]);
          await page.evaluate(() => history.pushState({}, '', '?p=2'));
          await loadMedia(page, 'red', 42);
          await expect(dot).toHaveAttribute('data-screenshot-state', 'requires-part');
          await page.evaluate(() => history.pushState({}, '', '?p=3'));
          if (order === 'timeline') await completeSelection(page, 3, '00:49');
          else await showSelection(page, 3);
          expect(await playSegments(page, ['22222222', '33333333'], capacity, order)).toBe('red');
          const confirm = page.locator('[data-confirm-video-part]');
          await expect(confirm).toContainText('P3');
          expect(await readVideoDraftEntries(extensionPage)).toMatchObject([
            { requestedScreenshotCount: 1, screenshotRefCount: 0 }
          ]);
          if (order === 'timeline') await completeSelection(page, 3);
          expect(await playSegments(page, ['33333333'], capacity)).toBe('blue');
          await expect(confirm).toContainText('P3');
          await confirm.click();
          await expect
            .poll(() => readVideoDraftEntries(extensionPage))
            .toMatchObject([{ requestedScreenshotCount: 1, screenshotRefCount: 1 }]);
          const { paths, markdown } = await download(page, extensionPage, 1);
          expect(markdown).toContain('[P3 0:07]');
          await expectScreenshot(extensionPage, paths, markdown);
        }
      );
  test('media ownership rejects a stale active row and requires verification for a matching blob', async ({
    context,
    extensionPage
  }) => {
    const { page, add, marks, navigate, confirm } = await setup(context, extensionPage, 2);
    await showSelection(page, 2);
    await page.locator('.video-pod__list').evaluate((list) => {
      list.insertAdjacentHTML(
        'afterbegin',
        '<div class="video-pod__item" data-key="11111111"><span class="duration">00:58</span></div>'
      );
      list.insertAdjacentHTML(
        'beforeend',
        '<div class="video-pod__item" data-key="33333333"><span class="duration">00:49</span></div>'
      );
    });
    await navigate(3);
    await page.locator('.amt').evaluate((el) => {
      el.textContent = '（3/3）';
    });
    expect(await playSegments(page, ['22222222'], 300)).toBe('red');
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await page.locator('.video-pod__list').evaluate((list) => {
      const rows = list.querySelectorAll('.video-pod__item');
      rows[1].classList.remove('active');
      const previous = rows[1].querySelector('.duration');
      const current = rows[2].querySelector('.duration');
      if (!previous || !current) throw new Error('Missing durations');
      previous.textContent = '00:49';
      rows[2].classList.add('active');
      current.textContent = '00:46';
    });
    expect(await playSegments(page, ['33333333'], 300)).toBe('blue');
    await add.click();
    await expect(marks).toHaveCount(0);
    await expect(confirm).toContainText('P3');
    await confirm.click();
    await add.click();
    await expect(marks).toHaveText(['00:07']);
    await expect(confirm).toHaveCount(0);
  });
  test('media ownership never pairs a new counter with a stale active CID', async ({
    context,
    extensionPage
  }) => {
    const { page, add, marks, navigate } = await setup(context, extensionPage, 2);
    await showSelection(page, 2);
    await navigate(3);
    await page.locator('.amt').evaluate((el) => {
      el.textContent = '（3/3）';
    });
    expect(await playSegments(page, ['22222222'], 300)).toBe('red');
    await add.click();
    await expect(marks).toHaveCount(0);
    expect(await readVideoDraftEntries(extensionPage)).toHaveLength(0);
  });
  for (const mode of ['ahead', 'conflict', 'normal'])
    test(
      'media ownership protects the first quick note on ' + mode,
      async ({ context, extensionPage }) => {
        const { page, navigate, marks, confirm } = await setup(context, extensionPage, 2, true);
        if (mode === 'ahead') {
          await loadMedia(page, 'blue', 7);
          await navigate(3);
        } else if (mode === 'conflict') {
          await showSelection(page, 2);
          await navigate(3);
          expect(await playSegments(page, ['33333333'], 300)).toBe('blue');
        }
        const trigger = page.locator('[data-aiob-video-control-bar-button]');
        const input = page.locator('[data-aiob-video-control-bar-note-input]');
        await trigger.click();
        await input.fill('first-note-kept');
        await input.press('Enter');
        await expect(page.locator('[data-video-notice="switching"]')).toBeVisible();
        await expect(input).toHaveValue('first-note-kept');
        await expect(marks).toHaveCount(0);
        if (mode === 'conflict') {
          await page.locator('.amt').evaluate((el) => {
            el.textContent = '（3/3）';
          });
          await page.locator('.video-pod__item').evaluate((el: HTMLElement) => {
            el.dataset.key = '33333333';
          });
          await input.press('Enter');
        }
        await expect(confirm).toContainText(mode === 'normal' ? 'P2' : 'P3');
        await confirm.click();
        await expect(input).toBeFocused();
        await expect(input).toHaveValue('first-note-kept');
        await input.press('Enter');
        await expect(input).toHaveCount(0);
        await expect
          .poll(() => readVideoDraftEntries(extensionPage))
          .toMatchObject([{ captureCount: 1 }]);
        await expandVideoPanel(page);
        await expect(marks).toHaveText([mode === 'normal' ? '00:42' : '00:07']);
        const { markdown } = await download(page, extensionPage, 1);
        expect(markdown.match(/first-note-kept/gu)).toHaveLength(1);
      }
    );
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
        // Even a matching preload cannot prove ownership with only one
        // rendered row of a three-part list.
        await expect(confirm).toContainText('P3');
        await confirm.click();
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
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx) throw new Error('No 2D canvas for pixel verification');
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
    await page.locator('.amt').evaluate((counter) => {
      counter.textContent = '（3/3）';
    });
    await quick.press('Enter');
    await expect(quick).toHaveValue('late counter');
    await expect(page.locator('[data-confirm-video-part]')).toHaveCount(0);
    await page
      .locator('.video-pod__item')
      .first()
      .evaluate((item) => {
        item.setAttribute('data-key', '33333333');
      });
    await quick.press('Enter');
    await expect(quick).toHaveValue('late counter');
    await page.locator('[data-confirm-video-part]').click();
    await expect(quick).toBeFocused();
    await expect(quick).toHaveValue('late counter');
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
    const { page, tabId, navigate, confirm } = await setup(context, extensionPage, 2);
    await expect(confirm).toContainText('P2');
    await confirm.click();
    await holdPendingScreenshot(page, extensionPage, tabId);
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
            func: () => {
              const win: PlaybackFixtureWindow = window;
              if (!win.releaseJpeg) throw new Error('Missing releaseJpeg callback');
              win.releaseJpeg();
            }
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
    expect(markdown).toContain(basename(jpeg));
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
