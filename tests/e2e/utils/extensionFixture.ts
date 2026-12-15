import { test, type BrowserContext, type Page } from '@playwright/test';
import { launchExtensionContext } from './extensionContext';

function extensionPage(entry: 'content-orchestrator-harness.html' | 'options/index.html') {
  return async ({ context }: { context: BrowserContext }, use: (page: Page) => Promise<void>) => {
    const installed = entry === 'options/index.html';
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', installed ? {} : { timeout: 15000 }));
    const target = new URL('/' + entry, worker.url());
    if (target.protocol !== 'chrome-extension:' || !target.hostname) {
      throw new Error(`Missing extension identity in ${worker.url()}`);
    }
    const page = await context.newPage();
    try {
      await page.goto(target.href, {
        waitUntil: installed ? 'load' : 'domcontentloaded'
      });
      await use(page);
    } finally {
      await page.close();
    }
  };
}

export const testWithExtension = test.extend<{ extensionPage: Page }>({
  context: async ({ browserName }, use, testInfo) => {
    void browserName;
    const session = await launchExtensionContext(testInfo.outputPath('downloads'));
    try {
      await use(session.context);
    } finally {
      await session.close();
    }
  },
  extensionPage: extensionPage('content-orchestrator-harness.html')
});

export const testWithDownloads = testWithExtension.extend({
  context: async ({ browserName }, use, testInfo) => {
    void browserName;
    const session = await launchExtensionContext(testInfo.outputPath('downloads'), {
      acceptDownloads: false
    });
    try {
      await session.context.tracing.start({ screenshots: true, snapshots: true });
      try {
        await use(session.context);
      } finally {
        await session.context.tracing.stop({
          path:
            testInfo.status !== testInfo.expectedStatus
              ? testInfo.outputPath('trace.zip')
              : undefined
        });
      }
    } finally {
      await session.close();
    }
  }
});

// Production builds omit the orchestrator harness. Use the installed Options page explicitly.
const installedPage = extensionPage('options/index.html');
export const installedTest = testWithExtension.extend({ extensionPage: installedPage });
export const installedDownloadsTest = testWithDownloads.extend({ extensionPage: installedPage });
