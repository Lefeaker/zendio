import { expect, type BrowserContext, type Page } from '@playwright/test';
import { seedOptions, type StoredOptionsFixture } from './extensionOptions';

export async function findCurrentTabId(extensionPage: Page, url: string): Promise<number> {
  const tabId = await extensionPage.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url === targetUrl)?.id ?? null;
  }, url);

  if (typeof tabId !== 'number') {
    throw new Error(`Unable to resolve tab id for ${url}`);
  }

  return tabId;
}

export async function injectContentRuntime(
  extensionPage: Page,
  tabId: number,
  options: { waitForReady?: boolean } = {}
): Promise<void> {
  await extensionPage.evaluate(
    async ({ targetTabId, waitForReady }) => {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: targetTabId },
        files: ['content/index.js']
      });
      if (!waitForReady) return;

      // The loader starts an import. As in injectClipper, wait for that import to
      // register the message router, then reject a stale runtime in the same document.
      if (!injection?.documentId || injection.frameId !== 0) {
        throw new Error('Missing main-frame content injection result');
      }
      const [readiness] = await chrome.scripting.executeScript({
        target: { tabId: targetTabId, documentIds: [injection.documentId] },
        world: 'ISOLATED',
        func: async () => {
          const runtime = globalThis.__AIIINOB_CONTENT_RUNTIME_PROMISE__;
          if (!runtime) return false;
          await runtime;
          return document.documentElement.dataset.aiobContentRuntime === 'true';
        }
      });
      if (!readiness?.result) throw new Error('Content runtime is not ready for messages');
    },
    { targetTabId: tabId, waitForReady: options.waitForReady }
  );
}

export async function openFixturePage(context: BrowserContext, url: string, html: string) {
  await context.route(url, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: html
    })
  );

  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return page;
}

export async function openFixtureWithRuntime(
  context: BrowserContext,
  extensionPage: Page,
  url: string,
  html: string,
  options?: StoredOptionsFixture
): Promise<{ page: Page; tabId: number }> {
  await seedOptions(extensionPage, options);
  const page = await openFixturePage(context, url, html);
  const tabId = await findCurrentTabId(extensionPage, page.url());
  await injectContentRuntime(extensionPage, tabId);
  return { page, tabId };
}

export async function selectFixtureText(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = document.getElementById('selectable')?.firstChild;
    if (!target) {
      throw new Error('Missing selectable fixture text.');
    }
    const range = document.createRange();
    range.setStart(target, 0);
    range.setEnd(target, target.textContent?.length ?? 0);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
}

export async function foreground(page: Page) {
  await page.bringToFront();
  const state = await page.evaluate(() => ({
    visibility: document.visibilityState,
    focused: document.hasFocus()
  }));
  expect(state).toEqual({ visibility: 'visible', focused: true });
  return state;
}

export async function openControlledPage(context: BrowserContext, url: string, html: string) {
  const page = await openFixturePage(context, url, html);
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await foreground(page);
  return page;
}
