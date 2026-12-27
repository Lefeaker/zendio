import { expect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { platform, arch } from 'node:os';
import { EXTENSION_PATH } from './utils/extensionContext';
import { testWithExtension } from './utils/extensionFixture';
import { createOptionsFixture, seedOptions } from './utils/extensionOptions';
import { findCurrentTabId, injectContentRuntime, openFixturePage } from './utils/contentRuntime';
import {
  startVideoMode,
  expandVideoPanel,
  dragSelectBilibiliRichText,
  churnBilibiliRuntime
} from './utils/videoListenerScopeHarness';
import { z } from 'zod';
import {
  BILIBILI_MAIN_COMMENT_TEXT,
  BILIBILI_REPLY_COMMENT_TEXT,
  buildBilibiliCommentsShadowFixture
} from './fixtures/bilibili-comments-shadow';

const BILIBILI_URL = 'https://www.bilibili.com/video/BV1capturePerformance/';
type BilibiliFixtureCounters = {
  highlightInsertions: Record<string, number>;
};

type ShadowListenerProbeCounts = {
  shadowListenerAdds: Record<string, number>;
  shadowListenerRemoves: Record<string, number>;
};

type BodyObserverProbeCounts = {
  bodyObserveCalls: number;
  disconnectCalls: number;
};

const COMMENT_FIXTURE_IDS = [
  'comments',
  'thread',
  'main-comment',
  'reply-comment',
  'main-rich-text',
  'reply-rich-text'
] as const;

async function installShadowListenerProbe(extensionPage: Page, tabId: number): Promise<void> {
  await extensionPage.evaluate(async (targetTabId) => {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        const runtimeGlobal = globalThis as typeof globalThis & {
          __aiobP04ShadowListenerProbeInstalled?: boolean;
          __aiobP04ShadowListenerProbe?: ShadowListenerProbeCounts;
        };
        if (runtimeGlobal.__aiobP04ShadowListenerProbeInstalled) {
          return;
        }
        runtimeGlobal.__aiobP04ShadowListenerProbeInstalled = true;
        runtimeGlobal.__aiobP04ShadowListenerProbe = {
          shadowListenerAdds: {},
          shadowListenerRemoves: {}
        };

        const readFixtureKey = (root: ShadowRoot): string | null => {
          const host = root.host;
          return host instanceof HTMLElement ? (host.dataset.fixture ?? null) : null;
        };
        const bumpCounter = (bucket: Record<string, number>, key: string): void => {
          bucket[key] = (bucket[key] ?? 0) + 1;
        };
        Object.defineProperty(ShadowRoot.prototype, 'addEventListener', {
          configurable: true,
          value: function addEventListener(
            this: ShadowRoot,
            type: string,
            listener: EventListenerOrEventListenerObject | null,
            options?: AddEventListenerOptions | boolean
          ) {
            const fixtureKey = readFixtureKey(this);
            if (fixtureKey) {
              bumpCounter(
                runtimeGlobal.__aiobP04ShadowListenerProbe!.shadowListenerAdds,
                `${fixtureKey}:${type}`
              );
            }
            return EventTarget.prototype.addEventListener.call(this, type, listener, options);
          }
        });
        Object.defineProperty(ShadowRoot.prototype, 'removeEventListener', {
          configurable: true,
          value: function removeEventListener(
            this: ShadowRoot,
            type: string,
            listener: EventListenerOrEventListenerObject | null,
            options?: EventListenerOptions | boolean
          ) {
            const fixtureKey = readFixtureKey(this);
            if (fixtureKey) {
              bumpCounter(
                runtimeGlobal.__aiobP04ShadowListenerProbe!.shadowListenerRemoves,
                `${fixtureKey}:${type}`
              );
            }
            return EventTarget.prototype.removeEventListener.call(this, type, listener, options);
          }
        });
      }
    });
  }, tabId);
}

async function readShadowListenerProbe(
  extensionPage: Page,
  tabId: number
): Promise<ShadowListenerProbeCounts> {
  const results = await extensionPage.evaluate(async (targetTabId) => {
    return await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        const runtimeGlobal = globalThis as typeof globalThis & {
          __aiobP04ShadowListenerProbe?: ShadowListenerProbeCounts;
        };
        return runtimeGlobal.__aiobP04ShadowListenerProbe ?? null;
      }
    });
  }, tabId);

  const probe = results[0]?.result;
  if (!probe) {
    throw new Error('Shadow listener probe was not installed in the content runtime.');
  }
  return probe;
}

async function installBodyObserverProbe(extensionPage: Page, tabId: number): Promise<void> {
  await extensionPage.evaluate(async (targetTabId) => {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => {
        const runtimeGlobal = globalThis as typeof globalThis & {
          __aiobU05BodyObserverProbe?: BodyObserverProbeCounts;
        };
        runtimeGlobal.__aiobU05BodyObserverProbe = { bodyObserveCalls: 0, disconnectCalls: 0 };
        const NativeMutationObserver = MutationObserver;
        class BodyObserverProbe extends NativeMutationObserver {
          observe(target: Node, options?: MutationObserverInit): void {
            if (target === document.body && options?.childList && options.subtree) {
              runtimeGlobal.__aiobU05BodyObserverProbe!.bodyObserveCalls += 1;
            }
            super.observe(target, options);
          }

          disconnect(): void {
            runtimeGlobal.__aiobU05BodyObserverProbe!.disconnectCalls += 1;
            super.disconnect();
          }
        }
        Object.defineProperty(globalThis, 'MutationObserver', {
          configurable: true,
          value: BodyObserverProbe
        });
      }
    });
  }, tabId);
}

async function readBodyObserverProbe(
  extensionPage: Page,
  tabId: number
): Promise<BodyObserverProbeCounts> {
  const results = await extensionPage.evaluate(async (targetTabId) => {
    return await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () =>
        (globalThis as typeof globalThis & { __aiobU05BodyObserverProbe?: BodyObserverProbeCounts })
          .__aiobU05BodyObserverProbe ?? null
    });
  }, tabId);
  const probe = results[0]?.result;
  if (!probe) throw new Error('Body observer probe was not installed in the content runtime.');
  return probe;
}

async function openProbedFixture(
  context: BrowserContext,
  extensionPage: Page,
  url: string,
  html: string
): Promise<{ page: Page; tabId: number }> {
  await seedOptions(
    extensionPage,
    createOptionsFixture(
      { selectionTriggerMode: 'modifier', selectionModifierKeys: ['shift'] },
      { highlightTheme: 'neonOrange' }
    )
  );
  const page = await openFixturePage(context, url, html);
  const tabId = await findCurrentTabId(extensionPage, page.url());
  await installShadowListenerProbe(extensionPage, tabId);
  await injectContentRuntime(extensionPage, tabId);
  return { page, tabId };
}

function bilibiliFixtureHtml(): string {
  return `<!doctype html>
    <html>
      <head><title>Bilibili Capture Platform Performance Fixture</title></head>
      <body>
        <main>
          <h1 class="video-title">Browser capture platform performance Bilibili video</h1>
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

async function countShadowHighlights(page: Page, fixtureId: string): Promise<number> {
  return await page.evaluate((targetFixtureId) => {
    function findHost(root: ParentNode): HTMLElement | null {
      const direct = root.querySelector<HTMLElement>(`[data-fixture="${targetFixtureId}"]`);
      if (direct) {
        return direct;
      }
      for (const element of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
        if (!element.shadowRoot) {
          continue;
        }
        const nested = findHost(element.shadowRoot);
        if (nested) {
          return nested;
        }
      }
      return null;
    }

    const host = findHost(document);
    return host?.shadowRoot?.querySelectorAll('mark[data-video-fragment-id]').length ?? 0;
  }, fixtureId);
}

async function readFixtureCounters(page: Page): Promise<BilibiliFixtureCounters> {
  return await page.evaluate(() => {
    const counters = (
      window as typeof window & {
        __bilibiliFixtureCounters?: BilibiliFixtureCounters;
      }
    ).__bilibiliFixtureCounters;
    if (!counters) {
      throw new Error('Bilibili fixture counters were not installed.');
    }
    return counters;
  });
}

function sumListenerAdds(
  counters: ShadowListenerProbeCounts,
  fixtureIds: readonly string[],
  eventNames = ['selectionchange', 'mousedown', 'mouseup', 'touchend', 'keyup']
): number {
  return fixtureIds.reduce((total, fixtureId) => {
    return (
      total +
      eventNames.reduce((eventTotal, eventName) => {
        return eventTotal + (counters.shadowListenerAdds[`${fixtureId}:${eventName}`] ?? 0);
      }, 0)
    );
  }, 0);
}

function readHighlightInsertions(counters: BilibiliFixtureCounters, fixtureId: string): number {
  return counters.highlightInsertions[fixtureId] ?? 0;
}

testWithExtension(
  'keeps Bilibili shadow listeners, restore counts, and scoped-root ownership stable under churn',
  async ({ context, extensionPage }) => {
    const { page, tabId } = await openProbedFixture(
      context,
      extensionPage,
      `${BILIBILI_URL}?p04=platform-performance`,
      bilibiliFixtureHtml()
    );

    await expect(page.locator('[data-aiob-video-control-bar-button="true"]')).toHaveCount(1);
    await installBodyObserverProbe(extensionPage, tabId);
    await startVideoMode(extensionPage, tabId);
    await expect(page.locator('[data-role="finish-btn"]')).toBeVisible({ timeout: 10000 });
    await expandVideoPanel(page);

    await dragSelectBilibiliRichText(page, 'main-rich-text');
    await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
    await expect(page.locator('[data-role="capture-item"]').last()).toContainText(
      BILIBILI_MAIN_COMMENT_TEXT
    );
    await expect.poll(() => countShadowHighlights(page, 'main-rich-text')).toBe(1);
    await expect.poll(() => countShadowHighlights(page, 'unrelated-shadow-host')).toBe(0);
    await expect
      .poll(() => readBodyObserverProbe(extensionPage, tabId))
      .toEqual({
        bodyObserveCalls: 1,
        disconnectCalls: 0
      });

    const afterSelectionCounters = await readFixtureCounters(page);
    const afterSelectionListenerProbe = await readShadowListenerProbe(extensionPage, tabId);
    const initialCommentListenerAdds = sumListenerAdds(
      afterSelectionListenerProbe,
      COMMENT_FIXTURE_IDS
    );
    expect(initialCommentListenerAdds).toBeGreaterThan(0);
    expect(sumListenerAdds(afterSelectionListenerProbe, ['unrelated-shadow-host'])).toBe(0);
    expect(readHighlightInsertions(afterSelectionCounters, 'main-rich-text')).toBe(1);
    expect(readHighlightInsertions(afterSelectionCounters, 'unrelated-shadow-host')).toBe(0);

    await churnBilibiliRuntime(page);
    await page.waitForTimeout(350);
    await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
    await expect.poll(() => countShadowHighlights(page, 'main-rich-text')).toBe(1);
    await expect.poll(() => countShadowHighlights(page, 'unrelated-shadow-host')).toBe(0);

    const afterChurnCounters = await readFixtureCounters(page);
    const afterChurnListenerProbe = await readShadowListenerProbe(extensionPage, tabId);
    expect(sumListenerAdds(afterChurnListenerProbe, COMMENT_FIXTURE_IDS)).toBe(
      initialCommentListenerAdds
    );
    expect(sumListenerAdds(afterChurnListenerProbe, ['unrelated-shadow-host'])).toBe(0);
    expect(readHighlightInsertions(afterChurnCounters, 'main-rich-text')).toBe(1);
    expect(readHighlightInsertions(afterChurnCounters, 'unrelated-shadow-host')).toBe(0);
    expect(await readBodyObserverProbe(extensionPage, tabId)).toEqual({
      bodyObserveCalls: 1,
      disconnectCalls: 0
    });

    await dragSelectBilibiliRichText(page, 'reply-rich-text');
    await expect(page.locator('[data-role="capture-item"]')).toHaveCount(2);
    await expect(page.locator('[data-role="capture-item"]').last()).toContainText(
      BILIBILI_REPLY_COMMENT_TEXT
    );
    await expect.poll(() => countShadowHighlights(page, 'reply-rich-text')).toBe(1);
  }
);

testWithExtension(
  'records foreground panel readiness and repeated comment capture latency',
  async ({ context, extensionPage }, testInfo) => {
    const samples = [];
    for (let sample = 0; sample < 5; sample += 1) {
      const { page, tabId } = await openProbedFixture(
        context,
        extensionPage,
        // A query change can restore the same BV's last draft. Each
        // latency sample measures startup and two captures in a fresh video.
        'https://www.bilibili.com/video/BV1capturePerformance' + sample + '/',
        bilibiliFixtureHtml()
      );
      try {
        await page.bringToFront();
        const foreground = await page.evaluate(() => ({
          visibility: document.visibilityState,
          focused: document.hasFocus()
        }));
        expect(foreground).toEqual({ visibility: 'visible', focused: true });
        const panelStarted = performance.now();
        await startVideoMode(extensionPage, tabId);
        await expandVideoPanel(page);
        await expect(page.locator('[data-role="add-btn"]')).toBeEnabled();
        const panelReadyMs = performance.now() - panelStarted;
        const captures = [];
        for (const [index, fixtureId] of ['main-rich-text', 'reply-rich-text'].entries()) {
          const captureStarted = performance.now();
          await dragSelectBilibiliRichText(page, fixtureId);
          const items = page.locator('[data-role="capture-item"]');
          await expect(items).toHaveCount(index + 1);
          await expect(items.last()).toContainText(
            index === 0 ? BILIBILI_MAIN_COMMENT_TEXT : BILIBILI_REPLY_COMMENT_TEXT
          );
          const note = items.last().locator('[data-capture-input]');
          await expect(note).toBeEditable();
          const captureReadyMs = performance.now() - captureStarted;
          captures.push({ fixtureId, captureReadyMs });
        }
        const notes = page.locator('[data-capture-input]');
        for (let index = 0; index < 2; index += 1) {
          await notes.nth(index).fill(`latency sample ${sample}, capture ${index}`);
          await expect(notes.nth(index)).toHaveValue(`latency sample ${sample}, capture ${index}`);
        }
        const after = await page.evaluate(() => ({
          visibility: document.visibilityState,
          focused: document.hasFocus()
        }));
        expect(after).toEqual(foreground);
        samples.push({ sample, foreground, panelReadyMs, captures });
      } finally {
        await page.close();
      }
    }
    const runtime = await readFile(path.join(EXTENSION_PATH, 'content/runtime.js'));
    const manifest = z
      .object({ version: z.string() })
      .parse(JSON.parse(await readFile(path.join(EXTENSION_PATH, 'manifest.json'), 'utf8')));
    const buildFiles = [
      'manifest.json',
      'content/runtime.js',
      'background/index.js',
      ...(await readdir(path.join(EXTENSION_PATH, 'chunks')))
        .filter((file) => file.endsWith('.js'))
        .map((file) => `chunks/${file}`)
    ].sort();
    const buildHash = createHash('sha256');
    for (const file of buildFiles) {
      buildHash.update(file).update(await readFile(path.join(EXTENSION_PATH, file)));
    }
    const latencyPath = testInfo.outputPath('video-interaction-latency.json');
    await writeFile(
      latencyPath,
      JSON.stringify(
        {
          browser: context.browser()?.version(),
          platform: platform(),
          arch: arch(),
          node: process.version,
          extensionPath: EXTENSION_PATH,
          extensionVersion: manifest.version,
          runtimeSha256: createHash('sha256').update(runtime).digest('hex'),
          buildSha256: buildHash.digest('hex'),
          buildFiles,
          profile: 'isolated persistent Chromium, headless',
          fixture: 'locally fulfilled Bilibili-shaped page; no network content or video decode',
          cache: 'fresh content page/session per sample; shared browser/extension process',
          panelBoundary: 'startVideoMode dispatch to expanded panel with enabled add button',
          captureBoundary: 'Shift+drag gesture to matching capture with editable note input',
          clock: 'Node performance.now; includes automation and assertion observation overhead',
          samples
        },
        null,
        2
      )
    );
    await testInfo.attach('video-interaction-latency.json', {
      contentType: 'application/json',
      path: latencyPath
    });
  }
);
