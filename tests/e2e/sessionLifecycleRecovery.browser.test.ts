import {
  clearVideoScreenshotCacheIndexedDb,
  readVideoScreenshotCacheIndexedDbSummary
} from './utils/videoScreenshotCacheIndexedDb';
import { VIDEO_SCREENSHOT_CACHE_MESSAGE } from '../../src/shared/videoScreenshotCache/messages';
import type { VideoSessionDraftPayloadShape } from '../../src/content/video/sessionDrafts';
import { readSessionExportAttempt } from '../../src/shared/sessionDrafts/exportAttempt';
import { configureSink, patchSinkOptions } from './utils/exportTitleSinks';
import { LEARNING_PROGRESS_KEY } from '../../src/shared/learningProgress';
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  injectContentRuntime,
  openFixtureWithRuntime,
  selectFixtureText,
  findCurrentTabId
} from './utils/contentRuntime';
import { installedTest, testWithExtension as test } from './utils/extensionFixture';
import { createOptionsFixture, seedOptions } from './utils/extensionOptions';
import {
  openVideoPanelFromControlBar,
  expandVideoPanel,
  youtubeFixtureHtml,
  YOUTUBE_URL,
  installVideoScreenshotProbe,
  readVideoScreenshotProbe,
  readVideoStorageSummary,
  releasePendingVideoScreenshotBlobs,
  submitControlBarNote
} from './utils/videoListenerScopeHarness';
import {
  durableNote,
  interceptRecoveryReply,
  openRecoveryReader,
  recoveryDrafts,
  releaseRecoveryReply
} from './utils/sessionRecoveryHarness';

test.beforeEach(async ({ extensionPage, context }) => {
  const cdp = await context.newCDPSession(extensionPage);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  await cdp.detach();
  await seedOptions(
    extensionPage,
    createOptionsFixture({ selectionTriggerMode: 'modifier', selectionModifierKeys: ['shift'] })
  );
  await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'en' }));
});

// The storage write resolves before the background worker finishes registering the
// document_end script. A registration cannot affect a navigation already in progress.
async function expectSelectionScript(extensionPage: Page) {
  await expect
    .poll(() =>
      extensionPage.evaluate(() =>
        chrome.scripting.getRegisteredContentScripts({ ids: ['zendio-selection-trigger'] })
      )
    )
    .toMatchObject([{ js: ['content/index.js'], runAt: 'document_end', allFrames: true }]);
}

test('starts the configured selection runtime at DOMContentLoaded while an image is still loading', async ({
  page,
  context,
  extensionPage
}) => {
  await expectSelectionScript(extensionPage);
  const url = 'https://session-readiness.test/article';
  let releaseImage = () => {};
  const held = new Promise<void>((resolve) => {
    releaseImage = resolve;
  });
  await context.route('https://session-readiness.test/slow.png', async (route) => {
    await held;
    await route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=',
        'base64'
      )
    });
  });
  await context.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><body><p id="text">The article is readable before its last image completes.</p><img src="/slow.png"></body></html>'
    })
  );
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#text')).toBeVisible();
    const automatic = await page
      .waitForFunction(
        () => document.documentElement.dataset.aiobContentRuntime === 'true',
        undefined,
        { timeout: 1500 }
      )
      .then(
        () => true,
        () => false
      );
    const loadFinished = await page.evaluate(() => document.readyState === 'complete');
    const tabId = await findCurrentTabId(extensionPage, url);
    const start = Date.now();
    const injection = injectContentRuntime(extensionPage, tabId);
    const explicitBeforeLoad = await Promise.race([
      injection.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500))
    ]);
    console.log(
      JSON.stringify({
        automatic,
        loadFinished,
        explicitBeforeLoad,
        explicitMs: Date.now() - start
      })
    );
    const paragraph = await page.locator('#text').boundingBox();
    if (!paragraph) throw new Error('Article paragraph missing');
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await page.keyboard.down('Shift');
    await page.mouse.move(paragraph.x + 2, paragraph.y + paragraph.height / 2);
    await page.mouse.down();
    await page.mouse.move(paragraph.x + paragraph.width - 2, paragraph.y + paragraph.height / 2);
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.locator('[data-action-id="reader"]').click();
    await expect(page.locator('[data-highlight-input]')).toHaveCount(1);
    expect(await page.evaluate(() => document.readyState)).not.toBe('complete');
    await page.locator('[data-action-id="reader:cancel"]').click();
    await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
    releaseImage();
    await injection;
    expect(loadFinished).toBe(false);
    expect(automatic, 'configured selection must not wait for window.load').toBe(true);
  } finally {
    releaseImage();
  }
});

test('shows the selected text before a delayed draft reply and removes all highlights on cancel', async ({
  page,
  extensionPage
}) => {
  const url = 'https://session-readiness.test/delayed-reader-draft';
  const text = 'This selected paragraph must appear before draft recovery responds.';
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<html><head><title>Reader startup</title></head><body><p id="selection">${text}</p></body></html>`
    })
  );
  await page.goto(url);
  const tabId = await findCurrentTabId(extensionPage, url);
  await injectContentRuntime(extensionPage, tabId);
  // executeScript can return while the content entry point is still importing its listener.
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true', {
    timeout: 3000
  });
  await page.evaluate(() => {
    const paragraph = document.getElementById('selection');
    if (!paragraph) throw new Error('Selection fixture missing');
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await extensionPage.evaluate(async (id) => {
    await chrome.tabs.sendMessage(id, { action: 'clipSelection' });
  }, tabId);
  await expect(page.locator('[data-action-id="reader"]')).toBeVisible();
  await interceptRecoveryReply(extensionPage, tabId, 'selectAndClaim', 'delay');
  try {
    await page.locator('[data-action-id="reader"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'selectAndClaim');
    await expect(page.locator('[data-highlight-input]')).toHaveCount(1);
    await expect(page.locator('mark.aiob-reader-highlight')).toHaveText(text);
    await expect(page.locator('.session-counter')).toHaveText('Collected 1 highlights');
    await expect(page.locator('[data-highlight-input]')).toHaveAttribute('readonly', '');
    await page.locator('[data-action-id="reader:cancel"]').click();
    await expect(page.locator('#aiob-reader-panel')).toHaveAttribute(
      'data-session-recovery',
      'busy'
    );
    await releaseRecoveryReply(extensionPage, tabId);
    await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
    await expect(page.locator('mark.aiob-reader-highlight')).toHaveCount(0);
    await expect(page.locator('#selection')).toHaveText(text);
    expect(await recoveryDrafts(extensionPage, url)).toHaveLength(0);
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
    await expect(page.locator('mark.aiob-reader-highlight')).toHaveCount(0);
  } finally {
    await releaseRecoveryReply(extensionPage, tabId);
  }
});

test('stops future automatic injection when selection triggering is disabled', async ({
  page,
  extensionPage
}) => {
  await expectSelectionScript(extensionPage);
  await extensionPage.evaluate(
    (options) => chrome.storage.sync.set({ options }),
    createOptionsFixture({ selectionTriggerMode: 'disabled', selectionModifierKeys: [] })
  );
  await expect
    .poll(() =>
      extensionPage.evaluate(
        async () =>
          (
            await chrome.scripting.getRegisteredContentScripts({
              ids: ['zendio-selection-trigger']
            })
          ).length
      )
    )
    .toBe(0);
  const url = 'https://session-readiness.test/disabled';
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<p>Automatic selection is disabled here.</p>'
    })
  );
  await page.goto(url, { waitUntil: 'load' });
  expect(
    await page.evaluate(() => document.documentElement.dataset.aiobContentRuntime)
  ).toBeUndefined();
});

test('real extension reload freezes the old panel and restores its note after page reload', async ({
  page,
  context,
  extensionPage
}, testInfo) => {
  const url = 'https://session-recovery.test/reload';
  const tabId = await openRecoveryReader(page, extensionPage, url);
  await durableNote(page, extensionPage, 'Keep my original note across extension reload');
  const before = (await recoveryDrafts(extensionPage, url))[0];
  if (!before?.record.lease) throw new Error('Leased Reader draft missing');
  expect(before.record.lease?.leaseId).toMatch(/^doc1:/);
  expect(before.record.lease.leaseExpiresAt).toBeGreaterThan(Date.now());
  const extensionUrl = extensionPage.url();
  const control = await context.newPage();
  await control.goto('chrome://extensions');
  await control.getByRole('button', { name: 'Developer mode', exact: true }).click();
  await extensionPage
    .evaluate(() => {
      chrome.runtime.reload();
    })
    .catch(() => undefined);
  await expect
    .poll(async () => {
      try {
        await control.goto(extensionUrl);
        return await control.evaluate(() => (chrome.runtime.id ? 'ready' : 'runtime-id-missing'));
      } catch (error) {
        return String(error);
      }
    })
    .toBe('ready');
  await page.locator('[data-highlight-input]').first().click();
  await expect(page.locator('#aiob-reader-panel')).toHaveAttribute(
    'data-session-recovery',
    'reload'
  );
  await expect(page.locator('[data-session-status]')).toContainText(/reload this page/i);
  await expect(page.locator('[data-action-id="reader:finish"]')).toBeDisabled();
  await expect(page.locator('[data-action-id="reader:finish"]')).toHaveCSS('opacity', '0.5');
  await expect(page.locator('[data-session-status]')).toHaveCSS('white-space', 'normal');
  expect(
    await page
      .locator('[data-session-status]')
      .evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
      )
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('recovery-visible.png') });
  await expect(page.locator('[data-highlight-input]').first()).toHaveValue(
    'Keep my original note across extension reload'
  );
  await expect(page.locator('[data-highlight-input]').first()).toHaveJSProperty('readOnly', true);
  await injectContentRuntime(control, tabId);
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(1);
  expect((await recoveryDrafts(control, url))[0]?.record.revision).toBe(before.record.revision);
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.locator('[data-action-id="reader:cancel"]').click()
  ]);
  await injectContentRuntime(control, tabId);
  await expect(page.locator('[data-highlight-input]').first()).toHaveValue(
    'Keep my original note across extension reload',
    { timeout: 15_000 }
  );
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(1);
  const recovered = (await recoveryDrafts(control, url))[0];
  if (!recovered) throw new Error('Recovered Reader draft missing');
  expect(recovered.key).toBe(before.key);
  expect(recovered.record.lease?.leaseId).not.toBe(before.record.lease?.leaseId);
  await durableNote(page, control, 'Editing works after reconnect');
  await page.locator('[data-action-id="reader:cancel"]').click();
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
  await expect.poll(async () => (await recoveryDrafts(control, url)).length).toBe(0);
  await control.close();
});

test('actual Finish retries a lost committed removal reply without downloading twice', async ({
  page,
  extensionPage
}) => {
  const url = 'https://session-recovery.test/terminal';
  const tabId = await openRecoveryReader(page, extensionPage, url);
  await durableNote(page, extensionPage, 'Export this note exactly once');
  const destination = page.locator('#aiob-reader-panel .export-destination-row');
  await destination.locator('summary').click();
  await destination.locator('[data-destination-id="downloads"]').click();
  await interceptRecoveryReply(extensionPage, tabId, 'removeExact', 'lose');
  await page.locator('[data-action-id="reader:finish"]').click();
  await expect
    .poll(async () =>
      extensionPage.evaluate(async () => (await chrome.downloads.search({}))[0]?.state)
    )
    .toBe('complete');
  const artifact = await extensionPage.evaluate(async () => (await chrome.downloads.search({}))[0]);
  if (!artifact?.filename) throw new Error('Completed download missing');
  const text = await readFile(artifact.filename, 'utf8');
  expect(text.match(/Export this note exactly once/gu)).toHaveLength(1);
  await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'removeExact');
  await expect(page.locator('#aiob-reader-panel')).toHaveAttribute(
    'data-session-recovery',
    'retry'
  );
  await expect.poll(async () => (await recoveryDrafts(extensionPage, url)).length).toBe(0);
  if (await page.locator('#aiob-support-prompt').count()) {
    await page.locator('#aiob-support-prompt').click({ position: { x: 3, y: 3 } });
    await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
  }
  await page.locator('[data-action-id="reader:finish"]').click();
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
  const downloads = await extensionPage.evaluate(() => chrome.downloads.search({}));
  expect(downloads).toHaveLength(1);
  expect(downloads[0]).toMatchObject({
    id: artifact.id,
    filename: artifact.filename,
    state: 'complete'
  });
  expect(await readFile(artifact.filename, 'utf8')).toBe(text);
});

test('completed Downloads returns the Reader ACK while native notification never replies', async ({
  page,
  context,
  extensionPage
}) => {
  const url = 'https://session-recovery.test/hanging-notification';
  await openRecoveryReader(page, extensionPage, url);
  await durableNote(page, extensionPage, 'The notification cannot hold this completed file');
  const destination = page.locator('#aiob-reader-panel .export-destination-row');
  await destination.locator('summary').click();
  await destination.locator('[data-destination-id="downloads"]').click();
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error('Extension background worker missing');
  await worker.evaluate(() => {
    Object.defineProperty(chrome.notifications, 'create', {
      configurable: true,
      value: () => {
        void chrome.storage.local.set({ testNotificationNeverReplied: true });
      }
    });
  });
  await page.locator('[data-action-id="reader:finish"]').click();
  await expect
    .poll(() =>
      extensionPage.evaluate(
        async () =>
          (await chrome.storage.local.get('testNotificationNeverReplied'))
            .testNotificationNeverReplied
      )
    )
    .toBe(true);
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
  const downloads = await extensionPage.evaluate(() => chrome.downloads.search({}));
  expect(downloads).toHaveLength(1);
  expect(downloads[0]?.state).toBe('complete');
  const file = downloads[0]?.filename;
  if (!file) throw new Error('Completed notification-independent output missing');
  expect(await readFile(file, 'utf8')).toContain(
    'The notification cannot hold this completed file'
  );
  await expect.poll(async () => (await recoveryDrafts(extensionPage, url)).length).toBe(0);
});

test('a lost Reader save ACK survives reload and never rewrites on ordinary Finish', async ({
  page,
  extensionPage
}) => {
  const url = 'https://session-recovery.test/unknown-export';
  const tabId = await openRecoveryReader(page, extensionPage, url);
  await durableNote(page, extensionPage, 'Original exported note');
  const destination = page.locator('#aiob-reader-panel .export-destination-row');
  await destination.locator('summary').click();
  await destination.locator('[data-destination-id="downloads"]').click();
  await interceptRecoveryReply(extensionPage, tabId, 'CLIP_RESULT', 'lose');
  await page.locator('[data-action-id="reader:finish"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'CLIP_RESULT');
  await expect(page.locator('[data-session-export-notice="reader"]')).toContainText('unknown');
  const downloads = await extensionPage.evaluate(() => chrome.downloads.search({}));
  expect(downloads).toHaveLength(1);
  expect(downloads[0]?.state).toBe('complete');
  const file = downloads[0]?.filename;
  if (!file) throw new Error('Completed Reader output missing');
  expect(await readFile(file, 'utf8')).toContain('Original exported note');
  expect(JSON.stringify(await recoveryDrafts(extensionPage, url))).toContain('"outcome":"unknown"');
  const readerPayload = (await recoveryDrafts(extensionPage, url))[0]?.record.payload;
  const readerAttempt =
    readerPayload && 'exportAttempt' in readerPayload
      ? readSessionExportAttempt(readerPayload.exportAttempt)
      : undefined;
  if (!readerAttempt) throw new Error('Durable Reader attempt missing');
  await expect
    .poll(() =>
      extensionPage.evaluate(
        async (key) => JSON.stringify((await chrome.storage.local.get(key))[key]),
        LEARNING_PROGRESS_KEY
      )
    )
    .toContain(readerAttempt.operationId);
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await expect(page.locator('[data-session-export-notice="reader"]')).toContainText('unknown', {
    timeout: 15_000
  });
  await page.locator('[data-action-id="reader:finish"]').click();
  expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
  await durableNote(page, extensionPage, 'A newer edit must survive confirming the old file');
  await page.locator('[data-export-recovery="confirm-saved"]').click();
  await expect(page.locator('[data-highlight-input]').first()).toHaveValue(
    'A newer edit must survive confirming the old file'
  );
  await expect(page.locator('[data-session-export-notice="reader"]')).toContainText('changed');
  expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
  await page.locator('[data-action-id="reader:finish"]').click();
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
  const finalDownloads = await extensionPage.evaluate(() => chrome.downloads.search({}));
  expect(finalDownloads).toHaveLength(2);
  const newer = finalDownloads.find((item) => item.id !== downloads[0]?.id);
  if (!newer?.filename) throw new Error('New Reader version missing');
  expect(await readFile(newer.filename, 'utf8')).toContain(
    'A newer edit must survive confirming the old file'
  );
});

test('a delayed real renewal reply cannot roll back a note typed while it is in flight', async ({
  page,
  extensionPage
}) => {
  const url = 'https://session-recovery.test/renewal';
  const tabId = await openRecoveryReader(page, extensionPage, url);
  await durableNote(page, extensionPage, 'Before delayed renewal');
  await interceptRecoveryReply(extensionPage, tabId, 'renewLease', 'delay');
  await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'renewLease', {
    timeout: 15_000
  });
  await page.locator('[data-highlight-input]').first().fill('User edit during delayed renewal');
  await releaseRecoveryReply(extensionPage, tabId);
  await expect
    .poll(async () => JSON.stringify(await recoveryDrafts(extensionPage, url)))
    .toContain('User edit during delayed renewal');
  await expect(page.locator('[data-highlight-input]').first()).toHaveValue(
    'User edit during delayed renewal'
  );
  await page.locator('[data-action-id="reader:cancel"]').click();
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
});

test('Video Finish resumes terminal cleanup without a second real export', async ({
  context,
  extensionPage
}) => {
  const url = `${YOUTUBE_URL}&recovery=terminal`;
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    url,
    youtubeFixtureHtml()
  );
  await openVideoPanelFromControlBar(page, 'Video note survives terminal retry', {
    captureScreenshotEnabled: false
  });
  await expandVideoPanel(page);
  await expect
    .poll(async () => JSON.stringify(await recoveryDrafts(extensionPage, url)))
    .toContain('Video note survives terminal retry');
  const destination = page.locator('#aiob-video-panel .export-destination-row');
  await destination.locator('summary').click();
  await destination.locator('[data-destination-id="downloads"]').click();
  await interceptRecoveryReply(extensionPage, tabId, 'removeExact', 'lose');
  await page.locator('[data-action-id="video:finish"]').click();
  await expect(page.locator('#aiob-video-panel')).toHaveAttribute('data-session-recovery', 'retry');
  await expect.poll(async () => (await recoveryDrafts(extensionPage, url)).length).toBe(0);
  if (await page.locator('#aiob-support-prompt').count()) {
    await page.locator('#aiob-support-prompt').click({ position: { x: 3, y: 3 } });
  }
  await page.locator('[data-action-id="video:finish"]').click();
  await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
  await expect
    .poll(async () =>
      extensionPage.evaluate(async () => (await chrome.downloads.search({}))[0]?.state)
    )
    .toBe('complete');
  const downloads = await extensionPage.evaluate(() => chrome.downloads.search({}));
  expect(downloads).toHaveLength(1);
  const exportedFile = downloads[0]?.filename;
  if (!exportedFile) throw new Error('Video export missing');
  expect(await readFile(exportedFile, 'utf8')).toContain('Video note survives terminal retry');
});

test('Video recovers a lost save ACK without a second file after explicit confirmation', async ({
  context,
  extensionPage
}) => {
  const url = `${YOUTUBE_URL}&recovery=unknown-export`;
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    url,
    youtubeFixtureHtml()
  );
  await openVideoPanelFromControlBar(page, 'Video output exists before its reply is lost', {
    captureScreenshotEnabled: false
  });
  await expandVideoPanel(page);
  const destination = page.locator('#aiob-video-panel .export-destination-row');
  await destination.locator('summary').click();
  await destination.locator('[data-destination-id="downloads"]').click();
  await interceptRecoveryReply(extensionPage, tabId, 'videoClip', 'lose');
  await page.locator('[data-action-id="video:finish"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'videoClip');
  await expect(page.locator('[data-session-export-notice="video"]')).toContainText('unknown');
  const downloads = await extensionPage.evaluate(() => chrome.downloads.search({}));
  expect(downloads).toHaveLength(1);
  const file = downloads[0]?.filename;
  if (!file) throw new Error('Video output missing');
  expect(await readFile(file, 'utf8')).toContain('Video output exists before its reply is lost');
  const videoPayload = (await recoveryDrafts(extensionPage, url))[0]?.record.payload;
  const videoAttempt =
    videoPayload && 'exportAttempt' in videoPayload
      ? readSessionExportAttempt(videoPayload.exportAttempt)
      : undefined;
  if (!videoAttempt) throw new Error('Durable Video attempt missing');
  await expect
    .poll(() =>
      extensionPage.evaluate(
        async (key) => JSON.stringify((await chrome.storage.local.get(key))[key]),
        LEARNING_PROGRESS_KEY
      )
    )
    .toContain(videoAttempt.operationId);
  if (await page.locator('#aiob-support-prompt').count()) {
    await page.locator('#aiob-support-prompt').click({ position: { x: 3, y: 3 } });
    await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
  }
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await expect(page.locator('[data-session-export-notice="video"]')).toContainText('unknown', {
    timeout: 15_000
  });
  await expandVideoPanel(page);
  await page.locator('[data-action-id="video:finish"]').click();
  expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
  await page.locator('[data-export-recovery="confirm-saved"]').click();
  await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
  expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
  await expect.poll(async () => (await recoveryDrafts(extensionPage, url)).length).toBe(0);
});

for (const [language, label] of [
  ['de', 'Geprüft, erneut speichern'],
  ['zh-CN', '已核对，重新保存']
] as const) {
  test(`unknown export recovery controls remain usable in ${language}`, async ({
    page,
    extensionPage
  }, testInfo) => {
    await extensionPage.evaluate(
      (locale) => chrome.storage.sync.set({ language: locale }),
      language
    );
    const url = `https://session-recovery.test/unknown-layout-${language}`;
    const tabId = await openRecoveryReader(page, extensionPage, url);
    const destination = page.locator('#aiob-reader-panel .export-destination-row');
    await destination.locator('summary').click();
    await destination.locator('[data-destination-id="downloads"]').click();
    await interceptRecoveryReply(extensionPage, tabId, 'CLIP_RESULT', 'lose');
    await page.locator('[data-action-id="reader:finish"]').click();
    const notice = page.locator('[data-session-export-notice="reader"]');
    await expect(notice.locator('[data-export-recovery="save-again"]')).toHaveText(label);
    if (await page.locator('#aiob-support-prompt').count()) {
      await page.locator('#aiob-support-prompt').click({ position: { x: 3, y: 3 } });
      await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
    }
    expect(
      await notice.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return (
          element.scrollWidth <= element.clientWidth &&
          [...element.querySelectorAll('button')].every((button) => {
            const rect = button.getBoundingClientRect();
            return rect.left >= bounds.left && rect.right <= bounds.right && rect.height >= 28;
          })
        );
      })
    ).toBe(true);
    await testInfo.attach('unknown-recovery-layout', {
      body: await page.screenshot(),
      contentType: 'image/png'
    });
    await notice.locator('[data-export-recovery="confirm-saved"]').click();
    await expect(page.locator('#aiob-reader-panel')).toHaveCount(0);
    expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
  });
}

async function setAttachmentRecoveryClock(
  context: BrowserContext,
  extensionPage: Page,
  tabId: number,
  instant: number
) {
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error('Background worker missing');
  await worker.evaluate((now) => {
    globalThis.Date = new Proxy(Date, {
      construct(target, args, newTarget) {
        return Reflect.construct(target, args.length ? args : [now], newTarget) as Date;
      }
    });
    Date.now = () => now;
  }, instant);
  await extensionPage.evaluate(
    async ({ id, now }) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: (value) => {
          Date.now = () => value;
        },
        args: [now]
      });
    },
    { id: tabId, now: instant }
  );
}

async function openTwoAttachmentRecoveryVideo(
  context: BrowserContext,
  extensionPage: Page,
  faultAt: number | (() => Promise<void>),
  clock?: number
) {
  const url = `${YOUTUBE_URL}&recovery=two-attachments`;
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    url,
    youtubeFixtureHtml()
  );
  if (typeof faultAt === 'function') {
    await faultAt();
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
  }
  await installVideoScreenshotProbe(extensionPage, tabId);
  if (clock !== undefined) await setAttachmentRecoveryClock(context, extensionPage, tabId, clock);
  await openVideoPanelFromControlBar(page, 'First attachment note', {
    captureScreenshotEnabled: true
  });
  await expect
    .poll(async () => (await readVideoScreenshotProbe(extensionPage, tabId)).pendingBlobCallbacks)
    .toBe(1);
  await releasePendingVideoScreenshotBlobs(extensionPage, tabId, 'success');
  await expandVideoPanel(page);
  await expect(page.locator('[data-action-id="video:toggle-screenshot"]').first()).toHaveAttribute(
    'data-screenshot-state',
    'on'
  );
  await extensionPage.evaluate(async (id) => {
    await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => {
        const video = document.querySelector('video');
        if (video) video.currentTime = 84;
      }
    });
  }, tabId);
  await submitControlBarNote(page, 'Second attachment note', { captureScreenshotEnabled: true });
  await expect
    .poll(async () => (await readVideoScreenshotProbe(extensionPage, tabId)).pendingBlobCallbacks)
    .toBe(1);
  await releasePendingVideoScreenshotBlobs(extensionPage, tabId, 'success');
  await expandVideoPanel(page);
  await expect(page.locator('[data-role="capture-item"]')).toHaveCount(2);
  await expect(page.locator('[data-action-id="video:toggle-screenshot"]').last()).toHaveAttribute(
    'data-screenshot-state',
    'on'
  );
  if (typeof faultAt === 'function') return { page, tabId, url };
  const destination = page.locator('#aiob-video-panel .export-destination-row');
  await destination.locator('summary').click();
  await destination.locator('[data-destination-id="downloads"]').click();
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error('Background worker missing');
  await worker.evaluate((failAt) => {
    const original = chrome.downloads.download.bind(chrome.downloads);
    const attempts: string[] = [];
    Object.defineProperty(chrome.downloads, 'download', {
      configurable: true,
      value: async (options: chrome.downloads.DownloadOptions) => {
        attempts.push(options.filename ?? '');
        await chrome.storage.local.set({ testAttachmentWriteAttempts: attempts });
        if (attempts.length === failAt) {
          await chrome.storage.local.set({ testAttachmentFaultFired: true });
          throw new Error('Fixture lost an attachment/note write reply');
        }
        return original(options);
      }
    });
  }, faultAt);
  return { page, tabId, url };
}

test('Alt+V joins a pending video draft claim and removes the floating shortcut until exit', async ({
  context,
  extensionPage
}) => {
  const url = YOUTUBE_URL + '&recovery=prompt';
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    url,
    youtubeFixtureHtml()
  );
  const note = 'Keep the existing draft when Alt+V overlaps restore';
  await openVideoPanelFromControlBar(page, note, { captureScreenshotEnabled: false });
  await expect
    .poll(async () => JSON.stringify(await recoveryDrafts(extensionPage, url)))
    .toContain(note);
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: youtubeFixtureHtml().replace('<div class="ytp-right-controls"></div>', '')
    })
  );
  await page.reload();
  await interceptRecoveryReply(extensionPage, tabId, 'selectAndClaim', 'delay');
  await injectContentRuntime(extensionPage, tabId);
  const shortcut = page.locator('.video-floating-prompt__bubble');
  try {
    await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'selectAndClaim');
    await expect(shortcut).toBeVisible();
    await page.keyboard.press('Alt+v');
  } finally {
    await releaseRecoveryReply(extensionPage, tabId);
  }
  await expect(page.locator('.video-surface-window')).toHaveCount(1);
  await expandVideoPanel(page);
  await expect(page.locator('[data-capture-input]')).toHaveValue(note);
  await expect(shortcut).toHaveCount(0);
  await page.locator('.session-panel-collapse-trigger').click();
  await expect(page.locator('.video-surface-window')).toHaveClass(/is-collapsed/);
  await expect(shortcut).toHaveCount(0);
  await expandVideoPanel(page);
  await page.locator('[data-action-id="video:finish"]').click();
  await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
  await expect(shortcut).toBeVisible();
});

test('missing original screenshots require explicit omission before a restored video can finish', async ({
  context,
  extensionPage
}) => {
  const { page, tabId, url } = await openTwoAttachmentRecoveryVideo(context, extensionPage, 9999);
  const refs = async () => {
    const draft = (await recoveryDrafts(extensionPage, url))[0]?.record.payload as
      | VideoSessionDraftPayloadShape
      | undefined;
    return (
      draft?.captures.flatMap((c) =>
        c.kind === 'timestamp' && c.screenshotRef ? [c.screenshotRef.key] : []
      ) ?? []
    );
  };
  await expect.poll(refs).toHaveLength(2);
  const prior = await refs();
  await clearVideoScreenshotCacheIndexedDb(extensionPage);
  await page.reload();
  await installVideoScreenshotProbe(extensionPage, tabId);
  await injectContentRuntime(extensionPage, tabId);
  await expandVideoPanel(page);
  const notice = page.locator('[data-session-export-notice="video"]');
  await expect(notice).toContainText('Original screenshot unavailable');
  const expectNoCapture = async () =>
    expect(await readVideoScreenshotProbe(extensionPage, tabId)).toMatchObject({
      currentTimeWrites: 0,
      drawImageCalls: 0,
      toBlobCalls: 0,
      toDataUrlCalls: 0,
      pendingBlobCallbacks: 0
    });
  await expectNoCapture();
  const finish = page.locator('[data-action-id="video:finish"]');
  await finish.click();
  await expect(notice).toContainText('Original screenshot unavailable');
  await expectNoCapture();
  expect(await refs()).toEqual(prior);
  expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
  await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
  const toggles = page.locator('[data-action-id="video:toggle-screenshot"]');
  for (const item of [toggles.first(), toggles.last()]) {
    await item.click();
    await expect(item).toHaveAttribute('data-screenshot-state', 'off');
  }
  await expect(notice).toHaveCount(0);
  await expectNoCapture();
  await finish.click();
  await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
  const files = await extensionPage.evaluate(() => chrome.downloads.search({ state: 'complete' }));
  expect(files).toHaveLength(1);
  const content = await readFile(files[0].filename, 'utf8');
  expect(content).toContain('First attachment note');
  expect(content).toContain('Second attachment note');
  expect(content).not.toContain('![Screenshot]');
});

async function attachmentWriteAttempts(extensionPage: Page): Promise<string[]> {
  return extensionPage.evaluate(async () => {
    const value: unknown = (await chrome.storage.local.get('testAttachmentWriteAttempts'))
      .testAttachmentWriteAttempts;
    if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string'))
      throw new Error('Write attempt instrumentation missing');
    return value;
  });
}

for (const scenario of [
  'second-attachment',
  'stale-final-download',
  'note',
  'edit',
  'destination-plan',
  'missing-file',
  'reload',
  'reopen',
  'reload-legacy',
  'reload-missing-cache',
  'reload-destination-plan',
  'reload-yaml-prepare',
  'clock-boundary',
  'lost-continuation-ack'
] as const) {
  test(`attachment recovery: ${scenario} preserves real files and requires explicit continuation`, async ({
    context,
    extensionPage
  }, testInfo) => {
    const language = scenario === 'second-attachment' ? 'de' : scenario === 'note' ? 'zh-CN' : 'en';
    await extensionPage.evaluate(
      (locale) => chrome.storage.sync.set({ language: locale }),
      language
    );
    const faultAt = scenario === 'note' ? 3 : 2;
    const exportStartedAt = new Date(2026, 9, 15, 23, 59, 59).getTime();
    const originalPage = await openTwoAttachmentRecoveryVideo(
      context,
      extensionPage,
      faultAt,
      scenario === 'clock-boundary' ? exportStartedAt : undefined
    );
    let { page, tabId } = originalPage;
    const { url } = originalPage;
    if (scenario === 'clock-boundary') {
      await extensionPage.evaluate((options) => chrome.storage.sync.set({ options }), {
        ...createOptionsFixture(),
        templates: { video: 'Video/time-boundary_{yyyy}-{mm}-{dd}_{HHmmss}_{slug}.md' }
      });
      await expect(page.locator('#aiob-video-panel .export-destination-row')).toContainText(
        'time-boundary_'
      );
    }
    await page.locator('[data-action-id="video:finish"]').click();
    let notice = page.locator('[data-session-export-notice="video"]');
    try {
      await expect(notice.locator('[data-attachment-progress]')).toContainText(
        scenario === 'note' ? '2/2' : '1/2'
      );
    } catch (error) {
      console.log(
        'attachment-recovery-initial-diagnostic',
        JSON.stringify({
          scenario,
          native: await extensionPage.evaluate(async () => ({
            fault: await chrome.storage.local.get([
              'testAttachmentWriteAttempts',
              'testAttachmentFaultFired'
            ]),
            downloads: (await chrome.downloads.search({})).map(
              ({ id, state, filename, exists }) => ({ id, state, filename, exists })
            )
          })),
          drafts: await recoveryDrafts(extensionPage, url)
        })
      );
      throw error;
    }
    expect(
      await extensionPage.evaluate(
        async () =>
          (await chrome.storage.local.get('testAttachmentFaultFired')).testAttachmentFaultFired
      )
    ).toBe(true);
    if (language !== 'en') {
      await expect(notice.locator('[data-export-recovery="continue"]')).toHaveText(
        language === 'de' ? 'Geprüft, restliches Speichern fortsetzen' : '已核对，继续剩余保存'
      );
      expect(
        await notice.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return (
            element.scrollWidth <= element.clientWidth &&
            [...element.querySelectorAll('button')].every((button) => {
              const rect = button.getBoundingClientRect();
              return rect.left >= bounds.left && rect.right <= bounds.right && rect.height >= 28;
            })
          );
        })
      ).toBe(true);
      await testInfo.attach(`attachment-recovery-${language}`, {
        body: await page.screenshot(),
        contentType: 'image/png'
      });
    }
    const [originalDraft] = await recoveryDrafts(extensionPage, url);
    if (!originalDraft) throw new Error('Original draft missing');
    const payload = await extensionPage.evaluate(async (key) => {
      const records =
        await chrome.storage.local.get<Record<string, { payload: VideoSessionDraftPayloadShape }>>(
          key
        );
      return records[key]?.payload;
    }, originalDraft.key);
    const attempt =
      payload && 'exportAttempt' in payload
        ? readSessionExportAttempt(payload.exportAttempt)
        : undefined;
    if (!attempt?.attachmentProgress) throw new Error('Durable attachment progress missing');
    expect(attempt.attachmentProgress.confirmed).toHaveLength(faultAt - 1);
    const firstDownloads = await extensionPage.evaluate(() => chrome.downloads.search({}));
    expect(firstDownloads).toHaveLength(faultAt - 1);
    const firstFile = firstDownloads[0];
    if (!firstFile) throw new Error('First confirmed file missing');
    expect(await readFile(firstFile.filename)).toEqual(Buffer.from([255, 216, 255, 217]));
    if (await page.locator('#aiob-support-prompt').count())
      await page.locator('#aiob-support-prompt').click({ position: { x: 3, y: 3 } });
    await page.locator('[data-action-id="video:finish"]').click();
    expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(faultAt);

    if (scenario === 'clock-boundary') {
      expect(attempt.startedAt).toBe(exportStartedAt);
      expect(firstFile.filename).toContain('2026-10-15_235959_');
      await setAttachmentRecoveryClock(context, extensionPage, tabId, exportStartedAt + 2000);
    }

    if (scenario === 'edit') {
      await page.locator('[data-capture-input]').first().fill('Newer content must remain');
      await expect
        .poll(async () => JSON.stringify(await recoveryDrafts(extensionPage, url)))
        .toContain('Newer content must remain');
    } else if (scenario === 'destination-plan') {
      await extensionPage.evaluate((options) => chrome.storage.sync.set({ options }), {
        ...createOptionsFixture(),
        templates: { video: 'Changed/changed.md' }
      });
      await expect(page.locator('#aiob-video-panel .export-destination-row')).toContainText(
        'changed.md'
      );
    } else if (scenario === 'missing-file') {
      await extensionPage.evaluate((id) => chrome.downloads.removeFile(id), firstFile.id);
      await expect
        .poll(() =>
          extensionPage.evaluate(
            async (id) => (await chrome.downloads.search({ id }))[0]?.exists,
            firstFile.id
          )
        )
        .toBe(false);
    } else if (scenario.startsWith('reload') || scenario === 'reopen') {
      if (scenario === 'reload-legacy') {
        const [draft] = await recoveryDrafts(extensionPage, url);
        if (!draft) throw new Error('Original draft missing');
        await extensionPage.evaluate(async (key) => {
          const records =
            await chrome.storage.local.get<
              Record<string, { payload: VideoSessionDraftPayloadShape }>
            >(key);
          const record = records[key];
          if (!record) throw new Error('Original draft missing');
          if (record.payload.exportAttempt) delete record.payload.exportAttempt.rebuild;
          await chrome.storage.local.set({ [key]: record });
        }, draft.key);
      } else if (scenario === 'reload-missing-cache') {
        if (!payload) throw new Error('Original video payload missing');
        const refs = payload.captures.flatMap((capture) =>
          capture.kind === 'timestamp' && capture.screenshotRef ? [capture.screenshotRef] : []
        );
        expect(refs).toHaveLength(2);
        await extensionPage.evaluate(async (refs) => {
          const request = { type: 'AIIOB_VIDEO_SCREENSHOT_CACHE', operation: 'removeMany', refs };
          const result = await chrome.runtime.sendMessage<typeof request, { success: boolean }>(
            request
          );
          if (!result.success) throw new Error('Cache fixture removal failed');
        }, refs);
        // Normal cleanup must leave references in an unconfirmed export intact.
        const cache = await readVideoScreenshotCacheIndexedDbSummary(extensionPage);
        expect(cache.cacheKeys.sort()).toEqual(refs.map((ref) => ref.key).sort());
        await clearVideoScreenshotCacheIndexedDb(extensionPage);
        expect(
          (await readVideoScreenshotCacheIndexedDbSummary(extensionPage)).cacheEntryCount
        ).toBe(0);
      } else if (scenario === 'reload-destination-plan') {
        await extensionPage.evaluate((options) => chrome.storage.sync.set({ options }), {
          ...createOptionsFixture(),
          templates: { video: 'Changed/changed.md' }
        });
      }
      if (scenario === 'reload-yaml-prepare') {
        await extensionPage.evaluate((options) => chrome.storage.sync.set({ options }), {
          ...createOptionsFixture(),
          yamlConfig: {
            contentTypes: {
              video: {
                customFields: [
                  {
                    name: 'required_recovery_field',
                    type: 'text',
                    enabled: true,
                    required: true,
                    valuePath: 'missing_value'
                  }
                ]
              }
            }
          }
        });
      }
      if (scenario === 'reopen') {
        await page.close();
        page = await context.newPage();
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        tabId = await findCurrentTabId(extensionPage, url);
        await injectContentRuntime(extensionPage, tabId);
        notice = page.locator('[data-session-export-notice="video"]');
      } else {
        await page.reload();
        await injectContentRuntime(extensionPage, tabId);
      }
      await expect(notice.locator('[data-attachment-progress]')).toContainText('1/2', {
        timeout: 15_000
      });
      if (scenario === 'reload-missing-cache') {
        await expect(notice).toContainText('unavailable or changed');
        await expect(notice.locator('[data-export-recovery="continue"]')).toHaveCount(0);
      }
      await expandVideoPanel(page);
      await page.locator('[data-action-id="video:finish"]').click();
      expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(2);
      expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
      if (scenario === 'reload-legacy' || scenario === 'reload-missing-cache') {
        await expect(notice.locator('[data-export-recovery="continue"]')).toHaveCount(0);
        await expect(notice).toContainText('unavailable or changed');
        return;
      }
      await expect(notice.locator('[data-export-recovery="continue"]')).toHaveCount(1);
    } else if (scenario === 'lost-continuation-ack')
      await interceptRecoveryReply(extensionPage, tabId, 'videoClip', 'lose');

    if (scenario === 'reload-yaml-prepare') {
      const preparationFailure = page.waitForEvent('console', {
        predicate: (message) =>
          message.type() === 'error' && message.text().includes('required_recovery_field')
      });
      await notice.locator('[data-export-recovery="continue"]').click();
      await preparationFailure;
      await expect(notice.locator('[data-export-recovery="continue"]')).toBeVisible();
      const [retainedDraft] = await recoveryDrafts(extensionPage, url);
      const retainedPayload = retainedDraft?.record.payload;
      const retainedAttempt =
        retainedPayload && 'exportAttempt' in retainedPayload
          ? readSessionExportAttempt(retainedPayload.exportAttempt)
          : undefined;
      expect(retainedAttempt).toEqual(attempt);
      expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(2);
      expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
      await extensionPage.evaluate(
        (options) => chrome.storage.sync.set({ options }),
        createOptionsFixture()
      );
      expect((await recoveryDrafts(extensionPage, url))[0]?.key).toBe(retainedDraft?.key);
      await page.reload();
      await injectContentRuntime(extensionPage, tabId);
      await expandVideoPanel(page);
      await expect(notice.locator('[data-export-recovery="continue"]')).toBeVisible();
      const resumedPayload = (await recoveryDrafts(extensionPage, url))[0]?.record.payload;
      expect(
        resumedPayload && 'exportAttempt' in resumedPayload
          ? readSessionExportAttempt(resumedPayload.exportAttempt)
          : undefined
      ).toEqual(attempt);
    }
    if (scenario === 'stale-final-download') {
      const worker = context.serviceWorkers()[0];
      if (!worker) throw new Error('Background worker missing');
      await worker.evaluate(() => {
        // All three files are real. Only the first terminal lookup for the
        // Markdown returns the previous snapshot, without a synthetic event.
        const search = chrome.downloads.search.bind(chrome.downloads);
        let stale = true;
        Object.defineProperty(chrome.downloads, 'search', {
          configurable: true,
          value: async (query: chrome.downloads.DownloadQuery) => {
            const items = await search(query);
            const item = items[0];
            if (stale && item?.state === 'complete' && item.filename.endsWith('.md')) {
              stale = false;
              await chrome.storage.local.set({ testStaleDownloadId: item.id });
              return [{ ...item, state: 'in_progress' }];
            }
            return items;
          }
        });
      });
    }
    await notice.locator('[data-export-recovery="continue"]').click();
    if (
      scenario === 'edit' ||
      scenario === 'destination-plan' ||
      scenario === 'reload-destination-plan' ||
      scenario === 'missing-file'
    ) {
      await expect(notice).toContainText('unavailable or changed');
      expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(2);
      expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
      if (scenario === 'edit')
        await expect(page.locator('[data-capture-input]').first()).toHaveValue(
          'Newer content must remain'
        );
      else if (scenario === 'missing-file')
        await expect(readFile(firstFile.filename)).rejects.toThrow();
      else expect(await readFile(firstFile.filename)).toEqual(Buffer.from([255, 216, 255, 217]));
      console.log(
        'attachment-recovery-evidence',
        JSON.stringify({ scenario, writes: 2, confirmedMetadataRetained: true })
      );
      return;
    }
    if (scenario === 'lost-continuation-ack') {
      await expect(notice).toContainText('unknown');
      await expect(notice.locator('[data-export-recovery="continue"]')).toHaveCount(0);
      if (await page.locator('#aiob-support-prompt').count())
        await page.locator('#aiob-support-prompt').click({ position: { x: 3, y: 3 } });
      await page.locator('[data-action-id="video:finish"]').click();
      expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(4);
      await page.reload();
      await injectContentRuntime(extensionPage, tabId);
      await expect(notice).toContainText('unknown', { timeout: 15_000 });
      await expandVideoPanel(page);
      await page.locator('[data-action-id="video:finish"]').click();
      expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(4);
      await expect(notice.locator('[data-export-recovery="continue"]')).toHaveCount(0);
      await notice.locator('[data-export-recovery="confirm-saved"]').click();
      await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
      expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(4);
    } else {
      try {
        await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
      } catch (error) {
        // A file can already exist before Downloads acknowledges it. Distinguish a
        // missing ACK from a rejected edit or a pending terminal draft cleanup.
        const drafts = await recoveryDrafts(extensionPage, url);
        console.error(
          'attachment-recovery-close',
          JSON.stringify({
            scenario,
            operationId: attempt.operationId,
            panel: await page
              .locator('#aiob-video-panel')
              .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-session-recovery'))),
            notice: await notice.allTextContents(),
            downloads: await extensionPage.evaluate(async () =>
              (await chrome.downloads.search({})).map(({ id, state, error }) => ({
                id,
                state,
                error
              }))
            ),
            writes: (await attachmentWriteAttempts(extensionPage)).length,
            drafts: drafts.map(({ record }) => {
              const saved =
                'exportAttempt' in record.payload
                  ? readSessionExportAttempt(record.payload.exportAttempt)
                  : undefined;
              return {
                status: record.status,
                revision: record.revision,
                outcome: saved?.outcome,
                sameSnapshot: saved?.snapshotId === attempt.snapshotId,
                blocked: saved?.attachmentProgress?.blocked
              };
            })
          })
        );
        throw error;
      }
    }
    const files = await extensionPage.evaluate(() => chrome.downloads.search({}));
    expect(files).toHaveLength(3);
    const note = files.find((file) => file.filename.endsWith('.md'));
    if (!note) throw new Error('Final Markdown missing');
    if (scenario === 'stale-final-download') {
      expect(
        await extensionPage.evaluate(
          async () => (await chrome.storage.local.get('testStaleDownloadId')).testStaleDownloadId
        )
      ).toBe(note.id);
    }
    if (scenario === 'clock-boundary') {
      expect(note.filename).toContain('2026-10-15_235959_');
      expect(note.filename).not.toContain('2026-10-16_000001_');
    }
    const markdown = await readFile(note.filename, 'utf8');
    const references = [...markdown.matchAll(/!\[Screenshot\]\(([^)]+)\)/gu)].map(
      (match) => match[1]
    );
    expect(references).toHaveLength(2);
    for (const reference of references)
      expect(
        await readFile(path.join(path.dirname(note.filename), decodeURIComponent(reference)))
      ).toEqual(Buffer.from([255, 216, 255, 217]));
    expect(markdown).toContain('First attachment note');
    expect(markdown).toContain('Second attachment note');
    expect(await attachmentWriteAttempts(extensionPage)).toHaveLength(4);
    await expect
      .poll(() =>
        extensionPage.evaluate(
          async (key) => JSON.stringify((await chrome.storage.local.get(key))[key]),
          LEARNING_PROGRESS_KEY
        )
      )
      .toContain(attempt.operationId);
    console.log(
      'attachment-recovery-evidence',
      JSON.stringify({
        scenario,
        operationId: attempt.operationId,
        exportStartedAt: attempt.startedAt,
        notePath: note.filename,
        files: files.length,
        writes: 4,
        references,
        markdownSha256: createHash('sha256').update(markdown).digest('hex'),
        screenshotHex: 'ffd8ffd9'
      })
    );
  });
}

const preparationFailures: Array<{
  mode: 'encoding' | 'capacity';
  language: string;
  notice: string;
}> = [
  { mode: 'encoding', language: 'en', notice: 'Content could not be prepared' },
  { mode: 'capacity', language: 'zh-CN', notice: '附件数量过多或体积过大' }
];
for (const failure of preparationFailures) {
  test(`required screenshot ${failure.mode} failure retains the real Video draft and sends no files`, async ({
    context,
    extensionPage
  }) => {
    await extensionPage.evaluate(
      (language) => chrome.storage.sync.set({ language }),
      failure.language
    );
    const { page, tabId, url } = await openTwoAttachmentRecoveryVideo(context, extensionPage, 9999);
    await expect
      .poll(async () => (await readVideoStorageSummary(extensionPage)).cacheEntryCount)
      .toBe(2);
    await extensionPage.evaluate(
      async ({ id, mode }) => {
        await chrome.scripting.executeScript({
          target: { tabId: id },
          func: (failureMode: string) => {
            if (failureMode === 'encoding') {
              const descriptor: TypedPropertyDescriptor<Blob['arrayBuffer']> | undefined =
                Object.getOwnPropertyDescriptor(Blob.prototype, 'arrayBuffer');
              const original = descriptor?.value;
              if (!descriptor || !original) throw new Error('Missing Blob read method');
              Object.defineProperty(Blob.prototype, 'arrayBuffer', {
                ...descriptor,
                value: function (this: Blob) {
                  if (this.type === 'image/jpeg')
                    return Promise.reject(new Error('Injected screenshot encoding failure'));
                  return original.call(this);
                }
              });
            } else {
              const descriptor: TypedPropertyDescriptor<number> | undefined =
                Object.getOwnPropertyDescriptor(Blob.prototype, 'size');
              const original = descriptor?.get;
              if (!descriptor || !original) throw new Error('Missing Blob size getter');
              Object.defineProperty(Blob.prototype, 'size', {
                ...descriptor,
                get: function (this: Blob) {
                  return this.type === 'image/jpeg' ? 16 * 1024 * 1024 : original.call(this);
                }
              });
            }
          },
          args: [mode]
        });
      },
      { id: tabId, mode: failure.mode }
    );
    await page.locator('[data-action-id="video:finish"]').click();
    await expect(page.locator('[data-session-export-notice="video"]')).toContainText(
      failure.notice
    );
    expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
    await expect(page.locator('[data-capture-input]').first()).toHaveValue('First attachment note');
    await expect(page.locator('[data-capture-input]').last()).toHaveValue('Second attachment note');
    const retained = JSON.stringify(await recoveryDrafts(extensionPage, url));
    expect(retained).toContain('First attachment note');
    expect(retained).toContain('Second attachment note');
    expect(retained).not.toContain('"phase":"terminal"');
    // Reload removes the isolated-world fault and restores the existing durable draft/cache.
    await page.reload();
    const delayed = failure.mode === 'capacity';
    const cacheLoad = VIDEO_SCREENSHOT_CACHE_MESSAGE + ':load';
    if (delayed) await interceptRecoveryReply(extensionPage, tabId, cacheLoad, 'delay');
    await injectContentRuntime(extensionPage, tabId);
    await expect(page.locator('#aiob-video-panel')).toBeVisible();
    await expandVideoPanel(page);
    await expect(page.locator('[data-capture-input]').first()).toHaveValue('First attachment note');
    if (delayed)
      await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', cacheLoad);
    await page.locator('[data-action-id="video:finish"]').click();
    if (delayed) {
      expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
      await releaseRecoveryReply(extensionPage, tabId);
    }
    await expect
      .poll(
        async () =>
          (await extensionPage.evaluate(() => chrome.downloads.search({}))).filter(
            (file) => file.state === 'complete'
          ).length
      )
      .toBe(3);
    const files = await extensionPage.evaluate(() => chrome.downloads.search({}));
    const note = files.find((file) => file.filename.endsWith('.md'));
    if (!note) throw new Error('Missing exported note');
    const markdown = await readFile(note.filename, 'utf8');
    expect(markdown).toContain('First attachment note');
    expect(markdown).toContain('Second attachment note');
    expect([...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/gu)]).toHaveLength(2);
    for (const file of files.filter((file) => !file.filename.endsWith('.md'))) {
      expect((await readFile(file.filename)).toString('hex')).toBe('ffd8ffd9');
    }
    await expect(page.locator('#aiob-video-panel')).toHaveCount(0);
    await expect.poll(async () => (await recoveryDrafts(extensionPage, url)).length).toBe(0);
    await page.close();
  });
}

function requireDownload(file: string | undefined, kind: string): string {
  if (!file) throw new Error('Missing notebook export: ' + kind);
  return file;
}

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=';
async function pasteDiagram(editor: Locator) {
  await editor.evaluate((element, content) => {
    const bytes = Uint8Array.from(atob(content), (ch) => ch.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'diagram.png', { type: 'image/png' }));
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    );
  }, png);
}

for (const mode of ['reader', 'video'] as const) {
  test(`${mode} notebook survives switching and reload and exports without clippings`, async ({
    context,
    extensionPage
  }, testInfo) => {
    test.slow();
    const fixture = await openFixtureWithRuntime(
      context,
      extensionPage,
      mode === 'reader' ? 'https://session-notebook.test/article' : YOUTUBE_URL,
      mode === 'reader'
        ? '<title>Notebook</title><p id="selectable">An article excerpt.</p>'
        : youtubeFixtureHtml(),
      createOptionsFixture({ selectionTriggerMode: 'disabled' })
    );
    const { page, tabId } = fixture;
    await page.bringToFront();
    await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
    if (mode === 'reader') {
      await selectFixtureText(page);
      await extensionPage.evaluate(
        (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
        tabId
      );
      await page.locator('[data-action-id="reader"]').click();
    } else {
      await extensionPage.evaluate(
        (id) => chrome.tabs.sendMessage(id, { action: 'startVideoMode' }),
        tabId
      );
    }
    if (mode === 'video') await expandVideoPanel(page);
    const panel = page.locator(`#aiob-${mode}-panel`);
    const openNotebook = panel.getByRole('button', { name: 'Notebook', exact: true });
    const editor = panel.getByRole('textbox', { name: 'Notebook' });
    await panel.locator('.export-destination-row summary').click();
    await panel.locator('[data-destination-id="downloads"]').click();
    const switcher = panel.locator('.surface-window-header .session-notebook-toggle');
    const collapse = panel.locator('[data-action-id="session:toggleCollapse"]');
    await expect(switcher).toHaveAccessibleName('Notebook');
    await expect(panel.locator('.session-item-list')).not.toHaveAttribute('hidden');
    const position = await switcher.boundingBox();
    const right = await collapse.boundingBox();
    if (!position || !right) throw new Error('Missing panel header controls');
    expect(position.x + position.width).toBeLessThanOrEqual(right.x);
    expect(Math.abs(position.y - right.y)).toBeLessThan(2);
    await panel
      .locator('.resource-modal--session')
      .screenshot({ path: testInfo.outputPath('clippings.png') });
    await openNotebook.click();
    await expect(editor).toBeFocused();
    await expect(switcher).toHaveAccessibleName('Clippings');
    await expect(panel.locator('.session-item-list')).toBeHidden();
    await expect(panel.locator('.session-first-use-guide')).toBeHidden();
    await expect(panel.locator('.surface-window-body button:visible')).toHaveCount(0);
    await expect(panel.locator('.session-notebook-sheet')).toBeVisible();
    await expect(panel.locator('.session-footer-bar')).toBeVisible();
    if (mode === 'reader') await expect(editor.locator('mark')).toHaveText('An article excerpt.');
    const note = '# Review\n\n- **First thought**\n- 第二个想法';
    await editor.fill(note);
    await expect(editor.locator('h1')).toHaveText('Review');
    await expect(editor.locator('strong')).toHaveText('First thought');
    await editor.press('End');
    await pasteDiagram(editor);
    const pastedImage = editor.locator('img');
    await expect(pastedImage).toHaveJSProperty('naturalWidth', 1);
    await page.keyboard.insertText(' · after image');
    await pastedImage.click();
    await expect(pastedImage).toBeFocused();
    await page.keyboard.press('Delete');
    await expect(pastedImage).toHaveCount(0);
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(pastedImage).toHaveJSProperty('naturalWidth', 1);
    await panel.getByRole('button', { name: 'Clippings', exact: true }).click();
    await expect(editor).toBeHidden();
    if (mode === 'reader') await panel.locator('[data-action-id="reader:delete"]').click();
    await openNotebook.click();
    await expect(editor.locator('strong')).toHaveText('First thought');
    await expect
      .poll(async () => (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload, {
        timeout: 15000
      })
      .toMatchObject({
        notebook: expect.stringContaining('![diagram.png](aiob-attachment:'),
        [mode === 'reader' ? 'highlights' : 'captures']: []
      });
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await expect(panel).toBeAttached({ timeout: 20_000 });
    if (mode === 'video') await expandVideoPanel(page);
    await openNotebook.click();
    await expect(editor.locator('strong')).toHaveText('First thought');
    await expect(editor.locator('img')).toHaveJSProperty('naturalWidth', 1);
    await panel
      .locator('.resource-modal--session')
      .screenshot({ path: testInfo.outputPath('notebook.png') });
    await panel.locator(`[data-action-id="${mode}:finish"]`).click();
    const downloads = () =>
      extensionPage.evaluate(async () =>
        (await chrome.downloads.search({ state: 'complete' })).map((item) => item.filename)
      );
    await expect.poll(downloads, { timeout: 30000 }).toHaveLength(2);
    const files = await downloads();
    const markdown = await readFile(
      requireDownload(
        files.find((file) => file.endsWith('.md')),
        'Markdown'
      ),
      'utf8'
    );
    expect(markdown.match(/# Review/gu)).toHaveLength(1);
    expect(markdown).toContain('- **First thought**');
    expect(markdown).not.toContain('An article excerpt.');
    expect(markdown.indexOf('![diagram.png]')).toBeGreaterThan(markdown.indexOf('第二个想法'));
    expect(markdown.indexOf('after image')).toBeGreaterThan(markdown.indexOf('![diagram.png]'));
    expect(markdown).toContain('![diagram.png]');
    expect(markdown).not.toContain('aiob-attachment:');
    expect(
      await readFile(
        requireDownload(
          files.find((file) => file.endsWith('.png')),
          'PNG attachment'
        )
      )
    ).toEqual(Buffer.from(png, 'base64'));
    await expect(panel).toHaveCount(0);
  });
}

test('deleting the second same-second timestamp keeps the first through reload and export', async ({
  context,
  extensionPage
}) => {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    YOUTUBE_URL,
    youtubeFixtureHtml()
  );
  await openVideoPanelFromControlBar(page, 'Keep this link', { captureScreenshotEnabled: false });
  await expandVideoPanel(page);
  await page.locator('[data-role="add-note-input"]').click();
  const inputs = page.locator('[data-capture-input]');
  await expect(inputs).toHaveCount(2);
  await expect(inputs.last()).toBeFocused();
  await inputs.last().fill('Keep only this text');
  await inputs.last().press('Enter');
  const toggle = page.locator('.session-notebook-toggle');
  await toggle.click();
  const links = page.locator('.session-notebook-link');
  await expect(links).toHaveCount(2);
  await expect(page.locator('.session-notebook-editor')).toContainText('Keep only this text');
  expect(await links.last().getAttribute('href')).toBe(await links.first().getAttribute('href'));
  await links.last().focus();
  await links.last().press('Backspace');
  await expect(links.last()).toHaveClass(/is-selected/);
  await expect(links).toHaveCount(2);
  await page.keyboard.press('Backspace');
  await expect
    .poll(async () => {
      const payload = (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload;
      if (!payload || !('captures' in payload) || !Array.isArray(payload.captures)) return [];
      return payload.captures.map((item: unknown) => {
        if (!item || typeof item !== 'object' || !('kind' in item) || item.kind !== 'timestamp')
          return null;
        return 'notebookTimestampHidden' in item && item.notebookTimestampHidden === true;
      });
    })
    .toEqual([false, true]);
  await expect(links).toHaveCount(1);
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await expandVideoPanel(page);
  await toggle.click();
  await expect(links).toHaveCount(1);
  await expect(links.locator('..')).toContainText('Keep this link');
  await expect(page.locator('.session-notebook-editor')).toContainText('Keep only this text');
  await page.locator('.export-destination-row summary').click();
  await page.locator('[data-destination-id="downloads"]').click();
  await page.locator('[data-action-id="video:finish"]').click();
  const file = () =>
    extensionPage.evaluate(
      async () =>
        (await chrome.downloads.search({ state: 'complete' })).find((f) =>
          f.filename.endsWith('.md')
        )?.filename
    );
  await expect.poll(file).toBeTruthy();
  const markdown = await readFile(requireDownload(await file(), 'Markdown'), 'utf8');
  expect(markdown.match(/\[\d+:\d{2}\]\(/gu)).toHaveLength(1);
  expect(markdown).toContain(') Keep this link');
  expect(markdown).toContain('Keep only this text');
});

test('notebook timestamp selection and screenshot visibility are independent', async ({
  context,
  extensionPage
}) => {
  test.slow();
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    YOUTUBE_URL,
    youtubeFixtureHtml()
  );
  await installVideoScreenshotProbe(extensionPage, tabId);
  await openVideoPanelFromControlBar(page, 'Screenshot note', { captureScreenshotEnabled: true });
  await expect
    .poll(async () => (await readVideoScreenshotProbe(extensionPage, tabId)).pendingBlobCallbacks)
    .toBe(1);
  await releasePendingVideoScreenshotBlobs(extensionPage, tabId, 'success');
  await expandVideoPanel(page);
  await page.getByRole('button', { name: 'Notebook', exact: true }).click();
  const editor = page.locator('.session-notebook-editor');
  const dot = editor.locator('.session-notebook-dot');
  const image = editor.locator('.session-notebook-screenshot');
  await expect(editor).toContainText('Screenshot note');
  await expect(editor.locator('h2')).toBeVisible();
  await expect(dot).toHaveAttribute('aria-pressed', 'true');
  await expect(image).toBeVisible();
  const readScreenshot = () =>
    image.evaluate(async (node) => {
      if (!(node instanceof HTMLImageElement)) throw new Error('Expected a screenshot image');
      const data = await (await fetch(node.src)).arrayBuffer();
      return Array.from(new Uint8Array(data));
    });
  const originalBytes = await readScreenshot();
  expect(originalBytes.length).toBeGreaterThan(0);
  await image.press('Backspace');
  await expect(dot).toHaveAttribute('aria-pressed', 'false');
  await expect(image).toBeHidden();
  const savedTimestamp = async () => {
    const draft = (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload as
      | VideoSessionDraftPayloadShape
      | undefined;
    return draft?.captures.find((capture) => capture.kind === 'timestamp');
  };
  await expect
    .poll(savedTimestamp, { timeout: 15000 })
    .toMatchObject({ kind: 'timestamp', screenshotRef: expect.any(Object) });
  await expect
    .poll(async () => (await savedTimestamp())?.screenshotRequested ?? false, { timeout: 15000 })
    .toBe(false);
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await expect(page.locator('#aiob-video-panel')).toBeAttached({ timeout: 20_000 });
  await expandVideoPanel(page);
  await page.getByRole('button', { name: 'Notebook', exact: true }).click();
  await expect(dot).toHaveAttribute('aria-pressed', 'false');
  await expect(image).toBeHidden();
  await dot.click();
  await expect(image).toBeVisible();
  await expect(dot).toHaveAttribute('aria-pressed', 'true');
  expect(await readScreenshot()).toEqual(originalBytes);
  const link = editor.locator('.session-notebook-link');
  await expect(link).toHaveAttribute('href', /[?&]t=42/);
  await link.focus();
  await link.press('Backspace');
  expect(await link.evaluate((node) => node.ownerDocument.getSelection()?.toString())).toBe(
    await link.textContent()
  );
  await link.press('Backspace');
  await expect(link).toBeHidden();
  await expect(image).toBeVisible();
  await expect(editor).toContainText('Screenshot note');
  const timestamp = '[01:23](https://example.org/watch?t=83)';
  await editor.focus();
  await editor.evaluate((el) => {
    const line = Array.from(el.children).find((node) =>
      node.textContent?.includes('Screenshot note')
    );
    if (!line) throw new Error('Missing comment');
    const range = document.createRange();
    range.selectNodeContents(line);
    range.collapse(false);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.insertText(' **edited** ' + timestamp);
  await expect(editor.locator('strong')).toHaveText('edited');
  await expect(link).toHaveText('01:23');
  await page.keyboard.press('Backspace');
  await expect(link).toHaveClass(/is-selected/);
  await page.keyboard.press('Backspace');
  await expect(link).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(link).toHaveText('01:23');
  await link.evaluate((node) => {
    const range = document.createRange();
    range.setStartBefore(node);
    range.collapse(true);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.press('Delete');
  await expect(link).toHaveClass(/is-selected/);
  await page.keyboard.press('Delete');
  await expect(link).toHaveCount(0);
  await expect(image).toBeVisible();
  await page.locator('.export-destination-row summary').click();
  await page.locator('[data-destination-id="downloads"]').click();
  await page.locator('[data-action-id="video:finish"]').click();
  const files = () =>
    extensionPage.evaluate(async () =>
      (await chrome.downloads.search({ state: 'complete' })).map((item) => item.filename)
    );
  await expect.poll(files, { timeout: 30000 }).toHaveLength(2);
  const names = await files();
  const markdown = await readFile(
    requireDownload(
      names.find((name) => name.endsWith('.md')),
      'Markdown'
    ),
    'utf8'
  );
  expect(markdown.match(/Screenshot note/gu)).toHaveLength(1);
  expect(markdown).toContain('Screenshot note **edited**');
  expect(markdown).not.toContain('zendio-frame:');
  expect(markdown).toContain('![Screenshot]');
  expect(markdown).not.toMatch(/\[\d+:\d{2}\]\(/);
  expect([
    ...(await readFile(
      requireDownload(
        names.find((name) => !name.endsWith('.md')),
        'screenshot'
      )
    ))
  ]).toEqual(originalBytes);
});

test('reader notebook replaces the full article body in place and preserves generated YAML', async ({
  context,
  extensionPage
}) => {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://session-notebook.test/full',
    '<title>Chapter</title><article><h1>Chapter</h1><p id="selectable">A highlighted idea.</p><p>The rest of this article remains editable, including sentences that were never highlighted.</p></article>',
    createOptionsFixture({ selectionTriggerMode: 'disabled' }, { exportMode: 'full' })
  );
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await selectFixtureText(page);
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
    tabId
  );
  await page.locator('[data-action-id="reader"]').click();
  const panel = page.locator('#aiob-reader-panel');
  await panel.locator('.export-destination-summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  await panel.getByRole('button', { name: 'Notebook', exact: true }).click();
  const editor = panel.getByRole('textbox', { name: 'Notebook' });
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('never highlighted');
  await expect(editor).not.toContainText('clipped_at:');
  const mark = editor.locator('mark').first();
  await expect(mark).toHaveText('A highlighted idea.');
  await mark.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = el.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.insertText('A revised idea.');
  await expect(mark).toHaveText('A revised idea.');
  await panel.locator('[data-action-id="reader:finish"]').click();
  const note = () =>
    extensionPage.evaluate(
      async () =>
        (await chrome.downloads.search({ state: 'complete' })).find((f) =>
          f.filename.endsWith('.md')
        )?.filename
    );
  await expect.poll(note).toBeTruthy();
  const saved = await readFile(requireDownload(await note(), 'Markdown'), 'utf8');
  expect(saved).toContain('export_mode: "full"');
  expect(saved.match(/==A revised idea\.==/gu)).toHaveLength(1);
  expect(saved).not.toContain('A highlighted idea.');
  expect(saved.match(/never highlighted/gu)).toHaveLength(1);
});

for (const destination of ['downloads', 'local', 'rest'] as const) {
  installedTest(
    'worker interruption after durable attachment before acknowledgement in ' + destination,
    { tag: `@recovery/interruption/${destination}` },
    async ({ context, extensionPage }, testInfo) => {
      let configured: Awaited<ReturnType<typeof configureSink>> | undefined;
      try {
        const { page, tabId, url } = await openTwoAttachmentRecoveryVideo(
          context,
          extensionPage,
          async () => {
            configured = await configureSink(
              extensionPage,
              destination,
              testInfo.outputPath('downloads')
            );
            await patchSinkOptions(extensionPage, [
              { path: ['templates', 'video'], value: 'Video/interrupted.md' },
              {
                path: ['video', 'screenshotAttachment'],
                value: {
                  locationTemplate: './assets/interrupted',
                  fileNameTemplate: '${originalAttachmentFileName}',
                  markdownUrlFormat: ''
                }
              }
            ]);
          }
        );
        const sink = configured;
        if (!sink) throw new Error('Sink not configured');
        const worker = context.serviceWorkers()[0];
        if (!worker) throw new Error('Background worker missing');
        if (destination === 'rest') sink.holdWriteReply();
        await worker.evaluate((target) => {
          Object.defineProperty(globalThis, 'interruptedWorker', { value: true });
          const pause = async () => {
            await chrome.storage.local.set({ attachmentReplyPaused: true });
            await new Promise<void>(() => {});
          };
          if (target === 'downloads') {
            const start = chrome.downloads.download.bind(chrome.downloads);
            Object.defineProperty(chrome.downloads, 'download', {
              configurable: true,
              value: async (options: chrome.downloads.DownloadOptions) => {
                const id = await start(options);
                await pause();
                return id;
              }
            });
          } else if (target === 'local') {
            const prototype = FileSystemWritableFileStream.prototype;
            prototype.close = async function () {
              await WritableStream.prototype.close.call(this);
              await pause();
            };
          }
        }, destination);
        await page.locator('[data-action-id="video:finish"]').click();
        if (destination !== 'rest')
          await expect
            .poll(() =>
              extensionPage.evaluate(
                async () =>
                  (await chrome.storage.local.get('attachmentReplyPaused')).attachmentReplyPaused
              )
            )
            .toBe(true);
        const inspect = async () => {
          if (destination === 'downloads') {
            const files = await extensionPage.evaluate(() => chrome.downloads.search({}));
            if (files.length !== 1 || files[0]?.state !== 'complete') return null;
            return [...(await readFile(files[0].filename))];
          }
          const directory = 'Video/assets/interrupted';
          const names = await sink.list(directory);
          if (names.length !== 1) return null;
          return sink.readBytes(directory + '/' + names[0]);
        };
        const bytes = [255, 216, 255, 217];
        await expect.poll(inspect).toEqual(bytes);
        const [draft] = await recoveryDrafts(extensionPage, url);
        if (!draft?.record.lease) throw new Error('Missing interrupted draft lease');
        const attempt =
          'exportAttempt' in draft.record.payload
            ? readSessionExportAttempt(draft.record.payload.exportAttempt)
            : undefined;
        expect(attempt?.outcome).toBe('unknown');
        expect(await worker.evaluate(() => 'interruptedWorker' in globalThis)).toBe(true);
        // This persistent test profile owns its only extension worker.
        const cdp = await context.newCDPSession(extensionPage);
        await cdp.send('ServiceWorker.enable');
        await cdp.send('ServiceWorker.stopAllWorkers');
        await cdp.detach();
        await page.reload();
        await injectContentRuntime(extensionPage, tabId);
        // Reload drives recovery. Chromium can reuse the worker target while its
        // script restarts, so check the new execution context before timing the notice.
        const resumed = context
          .serviceWorkers()
          .find((candidate) => candidate.url() === worker.url());
        if (!resumed) throw new Error('Worker did not restart');
        expect(await resumed.evaluate(() => 'interruptedWorker' in globalThis)).toBe(false);
        await expect(page.locator('[data-session-export-notice="video"]')).toContainText(
          'unknown',
          { timeout: 15000 }
        );
        await expandVideoPanel(page);
        const [claimed] = await recoveryDrafts(extensionPage, url);
        expect(claimed).toMatchObject({
          key: draft.key,
          record: {
            status: 'active',
            payload: { exportAttempt: { operationId: attempt?.operationId, outcome: 'unknown' } }
          }
        });
        expect(claimed?.record.lease?.leaseId).toBeTruthy();
        expect(claimed?.record.lease?.leaseId).not.toBe(draft.record.lease.leaseId);
        await page.locator('[data-action-id="video:finish"]').click();
        expect((await recoveryDrafts(extensionPage, url))[0]?.key).toBe(draft.key);
        expect(await inspect()).toEqual(bytes);
        if (destination === 'rest') expect(sink.writeAttempts).toBe(1);
        if (destination !== 'downloads')
          expect(await sink.readBytes('Video/interrupted.md')).toBeNull();
      } finally {
        await configured?.close();
      }
    }
  );
}

test('long notebook keeps plain edits local and restores the edited body before download', async ({
  context,
  extensionPage
}) => {
  test.slow();
  const paragraph = '正文'.repeat(80);
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://session-notebook.test/long',
    '<title>Book</title><article><p id="selectable">First highlight</p>' +
      Array.from({ length: 600 }, (_, i) => '<p>Paragraph ' + i + ' ' + paragraph + '</p>').join(
        ''
      ) +
      '</article>',
    createOptionsFixture({ selectionTriggerMode: 'disabled' }, { exportMode: 'full' })
  );
  await page.bringToFront();
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await selectFixtureText(page);
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
    tabId
  );
  await page.locator('[data-action-id="reader"]').click();
  const panel = page.locator('#aiob-reader-panel');
  await panel.locator('.export-destination-summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  const toggle = panel.locator('.session-notebook-toggle');
  const editor = panel.locator('.session-notebook-editor');
  await toggle.click();
  await expect(editor).toBeFocused();
  const target = editor.locator('.notebook-line').filter({ hasText: 'Paragraph 300 ' }).first();
  await expect(target).toBeVisible();
  const sample = await target.evaluate((el) => {
    const node = el.firstChild;
    if (!node) throw new Error('Missing paragraph');
    const range = document.createRange();
    range.setStart(node, 14);
    range.collapse(true);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const editor = el.parentElement;
    if (!editor) throw new Error('Missing editor');
    let replaced = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) replaced += record.removedNodes.length;
    });
    observer.observe(editor, { childList: true });
    const start = performance.now();
    for (const data of 'long-NotebookEdit')
      editor.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'insertText',
          data,
          bubbles: true,
          cancelable: true
        })
      );
    return new Promise((resolve) =>
      queueMicrotask(() => {
        observer.disconnect();
        resolve({ replaced, elapsed: performance.now() - start });
      })
    );
  });
  console.log('Notebook typing', sample);
  expect(sample).toMatchObject({ replaced: 0 });
  await expect(target).toContainText('long-NotebookEdit');
  await editor.press('ControlOrMeta+z');
  await expect(target).not.toContainText('long-NotebookEdit');
  await editor.press('ControlOrMeta+Shift+z');
  await expect(target).toContainText('long-NotebookEdit');
  await expect
    .poll(async () => (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload, {
      timeout: 15000
    })
    .toMatchObject({
      notebook: expect.stringContaining('long-NotebookEdit'),
      notebookMeta: { reader: true },
      notebookBase: expect.stringContaining('First highlight')
    });
  const payload = (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload;
  expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(512 * 1024);
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await toggle.click();
  await expect(target).toContainText('long-NotebookEdit');
  await panel.locator('[data-action-id="reader:finish"]').click();
  const download = () =>
    extensionPage.evaluate(
      async () =>
        (await chrome.downloads.search({ state: 'complete' })).find((f) =>
          f.filename.endsWith('.md')
        )?.filename
    );
  await expect.poll(download).toBeTruthy();
  const saved = await readFile(requireDownload(await download(), 'Markdown'), 'utf8');
  expect(saved.match(/long-NotebookEdit/gu)).toHaveLength(1);
  expect(saved).toContain('Paragraph 599');
  expect(Buffer.byteLength(saved)).toBeGreaterThan(270 * 1024);
});

test('failed image paste blocks Finish until acknowledged even after switching views', async ({
  context,
  extensionPage
}) => {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    YOUTUBE_URL,
    youtubeFixtureHtml(),
    createOptionsFixture({ selectionTriggerMode: 'disabled' })
  );
  await page.bringToFront();
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'startVideoMode' }),
    tabId
  );
  await expandVideoPanel(page);
  const panel = page.locator('#aiob-video-panel');
  const toggle = panel.locator('.session-notebook-toggle');
  await toggle.click();
  const editor = panel.locator('.session-notebook-editor');
  await expect(editor).toBeFocused();
  await editor.fill('Keep my text');
  await editor.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File([], 'broken.png', { type: 'image/png' }));
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    );
  });
  await toggle.click();
  await panel.locator('[data-action-id="video:finish"]').click();
  await expect(panel.locator('.session-notebook-sheet [role=alert]:visible')).toBeVisible();
  await expect(editor).toContainText('Keep my text');
  await expect
    .poll(async () => (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload)
    .toMatchObject({ notebookMeta: { pasteFailed: true } });
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await expandVideoPanel(page);
  await panel.locator('[data-action-id="video:finish"]').click();
  await expect(panel.locator('.session-notebook-sheet [role=alert]:visible')).toBeVisible();
  await expect(editor).toContainText('Keep my text');
  await panel.locator('.session-notebook-sheet > button').click();
  await expect(panel.locator('.session-notebook-sheet [role=alert]:visible')).toHaveCount(0);
  await expect
    .poll(async () =>
      JSON.stringify((await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload)
    )
    .not.toContain('pasteFailed');
  await panel.locator('.export-destination-row summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  await panel.locator('[data-action-id="video:finish"]').click();
  await expect(panel).toHaveCount(0);
});

// The limit applies after compression. Exercise both sides of it with
// deterministic text so a successful compact save cannot masquerade as a rejection.
function oversizedNotebookText() {
  let seed = 507;
  return (
    Array.from({ length: 240000 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return String.fromCharCode(0x4e00 + Math.floor((seed / 4294967296) * 20000));
    }).join('') + ' END'
  );
}

test('oversized notebook exposes the full unsaved text and recovers after shortening', async ({
  context,
  extensionPage
}) => {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    YOUTUBE_URL,
    youtubeFixtureHtml(),
    createOptionsFixture({ selectionTriggerMode: 'disabled' })
  );
  await page.bringToFront();
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'startVideoMode' }),
    tabId
  );
  await expandVideoPanel(page);
  const panel = page.locator('#aiob-video-panel');
  await panel.locator('.session-notebook-toggle').click();
  const editor = panel.locator('.session-notebook-editor');
  await expect(editor).toBeFocused();
  const tooLarge = oversizedNotebookText();
  await editor.fill(tooLarge);
  const backup = panel.locator('.session-notebook-sheet textarea');
  await expect(backup).toBeVisible();
  expect((await backup.inputValue()) === tooLarge).toBe(true);
  await expect(panel.locator('.session-notebook-sheet')).toContainText('512 KiB');
  await editor.press('End');
  await pasteDiagram(editor);
  const image = editor.locator('img');
  await expect(image).toHaveJSProperty('naturalWidth', 1);
  await expect
    .poll(async () => (await backup.inputValue()).includes('![diagram.png](aiob-attachment:'))
    .toBe(true);
  // The preview must remain independently readable while all draft writes are rejected.
  const bytes = await image.evaluate(async (node: HTMLImageElement) =>
    Array.from(new Uint8Array(await (await fetch(node.src)).arrayBuffer()))
  );
  expect(Buffer.from(bytes)).toEqual(Buffer.from(png, 'base64'));
  expect((await backup.inputValue()).includes(tooLarge)).toBe(true);
  await editor.fill('Shorter');
  await expect(backup).toBeHidden();
  await expect
    .poll(async () => (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload)
    .toMatchObject({ notebook: 'Shorter' });
});
test('new highlights do not resurrect replaced paragraphs or import page changes', async ({
  context,
  extensionPage
}) => {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://session-notebook.test/full',
    '<title>Chapter</title><article><h1>Chapter</h1><p id="selectable">A highlighted idea.</p><p>The rest of this article remains editable, including sentences that were never highlighted.</p></article>',
    createOptionsFixture({ selectionTriggerMode: 'disabled' }, { exportMode: 'full' })
  );
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await selectFixtureText(page);
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
    tabId
  );
  await page.locator('[data-action-id="reader"]').click();
  const panel = page.locator('#aiob-reader-panel');
  await panel.locator('.export-destination-summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  await panel.getByRole('button', { name: 'Notebook', exact: true }).click();
  const editor = panel.getByRole('textbox', { name: 'Notebook' });
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('never highlighted');
  await expect(editor).not.toContainText('clipped_at:');

  const paragraph = editor
    .locator('.notebook-line')
    .filter({ hasText: 'never highlighted' })
    .first();
  await paragraph.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  });
  await page.keyboard.insertText('Corrected paragraph.');
  await expect(editor).toContainText('Corrected paragraph.');
  await panel.locator('.session-notebook-toggle').click();
  await page.evaluate(() => {
    const r = document.createRange();
    const node = document.querySelector('article p:last-child')?.firstChild;
    if (!node) throw Error('No second paragraph');
    r.setStart(node, 0);
    r.setEnd(node, 16);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  });
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
    tabId
  );
  await page.locator('[data-action-id="reader"]').click();
  const inputs = panel.locator('textarea[data-highlight-input]');
  await expect(inputs).toHaveCount(2);
  await inputs.last().fill('New annotation');
  await inputs.last().press('Enter');
  await page.evaluate(() => {
    const ad = document.createElement('p');
    ad.textContent = 'New subscription advert';
    document.querySelector('article')?.append(ad);
  });
  await panel.locator('[data-action-id="reader:finish"]').click();
  const note = () =>
    extensionPage.evaluate(
      async () =>
        (await chrome.downloads.search({ state: 'complete' })).find((f) =>
          f.filename.endsWith('.md')
        )?.filename
    );
  await expect.poll(note).toBeTruthy();
  const saved = await readFile(requireDownload(await note(), 'Markdown'), 'utf8');

  expect(saved).toContain('Corrected paragraph.');
  expect(saved).toContain('New annotation');
  expect(saved).toContain('The rest of this');
  expect(saved).not.toContain('New subscription advert');
  expect(saved).not.toContain('never highlighted');
});
test('short replacement of oversized article with MIME example survives reload', async ({
  context,
  extensionPage
}) => {
  test.slow();
  const paragraph = '正文'.repeat(80) + ' data:image/png';
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://session-notebook.test/long',
    '<title>Book</title><article><p id="selectable">First highlight</p>' +
      Array.from({ length: 1200 }, (_, i) => '<p>Paragraph ' + i + ' ' + paragraph + '</p>').join(
        ''
      ) +
      '</article>',
    createOptionsFixture({ selectionTriggerMode: 'disabled' }, { exportMode: 'full' })
  );
  await page.bringToFront();
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await selectFixtureText(page);
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
    tabId
  );
  await page.locator('[data-action-id="reader"]').click();
  const panel = page.locator('#aiob-reader-panel');
  await panel.locator('.export-destination-summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  const toggle = panel.locator('.session-notebook-toggle');
  const editor = panel.locator('.session-notebook-editor');
  await toggle.click();
  await expect(editor).toBeFocused();

  await editor.fill('Keep just this line');

  const current = async () => (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload;
  await expect.poll(current).toMatchObject({ notebook: 'Keep just this line' });
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await toggle.click();
  await expect(editor).toHaveText('Keep just this line');
  await panel.locator('[data-action-id="reader:finish"]').click();
  const file = () =>
    extensionPage.evaluate(
      async () =>
        (await chrome.downloads.search({ state: 'complete' })).find((f) =>
          f.filename.endsWith('.md')
        )?.filename
    );
  await expect.poll(file).toBeTruthy();
  const md = await readFile(requireDownload(await file(), 'Markdown'), 'utf8');
  expect(md.split('---').at(-1)?.trim()).toBe('Keep just this line');
});

test('video notebook and list agree on the last comment and preserve literal frame examples', async ({
  context,
  extensionPage
}) => {
  const { page } = await openFixtureWithRuntime(
    context,
    extensionPage,
    YOUTUBE_URL,
    youtubeFixtureHtml()
  );
  await openVideoPanelFromControlBar(page, 'Original message', { captureScreenshotEnabled: false });
  await expandVideoPanel(page);
  const panel = page.locator('#aiob-video-panel');
  const toggle = panel.locator('.session-notebook-toggle');
  const editor = panel.locator('.session-notebook-editor');
  await toggle.click();
  await expect(editor).toContainText('Original message');
  await editor.locator('.session-notebook-link').evaluate((el) => {
    const text = el.nextSibling;
    if (!text?.textContent) throw new Error('Missing timestamp comment');
    const range = document.createRange();
    range.selectNodeContents(text);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  await page.keyboard.insertText(' Notebook correction');
  await expect(editor).toContainText('Notebook correction');
  await toggle.click();
  const input = panel.locator('[data-capture-input]').first();
  await expect(input).toHaveValue('Notebook correction');
  await input.fill('List correction');
  await input.press('Enter');
  await toggle.click();
  await expect(editor).toContainText('List correction');
  await expect(editor).not.toContainText('Notebook correction');
  const literal = '```markdown\n![Screenshot](zendio-frame:example)\n```';
  await editor.fill('List correction\n\n' + literal);
  await panel.locator('.export-destination-row summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  await panel.locator('[data-action-id="video:finish"]').click();
  const file = () =>
    extensionPage.evaluate(
      async () =>
        (await chrome.downloads.search({ state: 'complete' })).find((f) =>
          f.filename.endsWith('.md')
        )?.filename
    );
  await expect.poll(file).toBeTruthy();
  const md = await readFile(requireDownload(await file(), 'Markdown'), 'utf8');
  expect(md).toContain(literal);
});

async function readNotebookDownload(file: string | undefined) {
  const content = await readFile(requireDownload(file, 'Markdown'), 'utf8');
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, '').trim();
}

async function openEditedArticle(context: BrowserContext, extensionPage: Page, comment = '') {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://session-notebook.test/recheck',
    '<title>Book</title><article><p id="selectable">First highlight</p><p>Other paragraphs which are long enough for article parsing and still remain in the article after edits.</p></article>',
    createOptionsFixture({ selectionTriggerMode: 'disabled' }, { exportMode: 'full' })
  );
  await page.bringToFront();
  await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
  await selectFixtureText(page);
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
    tabId
  );
  await page.locator('[data-action-id="reader"]').click();
  const panel = page.locator('#aiob-reader-panel');
  await panel.locator('.export-destination-summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  const toggle = panel.locator('.session-notebook-toggle'),
    editor = panel.locator('.session-notebook-editor'),
    input = panel.locator('textarea[data-highlight-input]').first();
  if (comment) {
    await input.fill(comment);
    await input.press('Enter');
  }
  await toggle.click();
  await expect(editor).toBeFocused();
  const finish = async () => {
    await panel.locator('[data-action-id="reader:finish"]').click();
    const file = () =>
      extensionPage.evaluate(
        async () =>
          (await chrome.downloads.search({ state: 'complete' })).find((f) =>
            f.filename.endsWith('.md')
          )?.filename
      );
    await expect.poll(file, { timeout: 5000 }).toBeTruthy();
    return readNotebookDownload(await file());
  };
  const current = async () => (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload;
  return { page, tabId, panel, toggle, editor, input, current, finish };
}
test('Notebook add first comment to existing full highlight after editing', async ({
  context,
  extensionPage
}) => {
  const { page, input, editor, toggle, finish } = await openEditedArticle(context, extensionPage);
  await editor.press('End');
  await page.keyboard.insertText(' revised');
  await toggle.click();
  await input.fill('First comment');
  await input.press('Enter');
  const md = await finish();
  expect(md.match(/First highlight/gu)).toHaveLength(1);
  expect(md).toContain('First comment');
});
test('Notebook independent numbered reference without highlight markup', async ({
  context,
  extensionPage
}) => {
  const { editor, toggle, input, finish } = await openEditedArticle(
    context,
    extensionPage,
    'My original note'
  );
  const own = 'My article [^1]\n\n[^1]: citation of book';
  await editor.fill(own);
  await toggle.click();
  const list = await input.inputValue();
  await input.fill('Corrected note');
  await input.press('Enter');
  const md = await finish();
  expect(list).toBe('My original note');
  expect(md).toContain('citation of book');
});
test('Notebook change a list comment with exact original definition in fenced example', async ({
  context,
  extensionPage
}) => {
  const { editor, toggle, input, finish } = await openEditedArticle(
    context,
    extensionPage,
    'Initial'
  );
  const literal = '\x60\x60\x60md\n[^1]: Initial\n\x60\x60\x60';
  await editor.fill(literal + '\n\n==First highlight==[^1]\n\n[^1]: Initial');
  await toggle.click();
  await input.fill('Latest value');
  await input.press('Enter');
  const md = await finish();
  expect(md).toContain(literal);
  expect(md).toMatch(/\[\^1\]: Latest value$/u);
});

test('Notebook retyping an emptied annotation waits for the previous list submission', async ({
  context,
  extensionPage
}) => {
  const { editor, page, toggle, input, finish, current } = await openEditedArticle(
    context,
    extensionPage,
    'Before'
  );
  const line = editor.locator('.notebook-annotation').first();
  await expect(line).toHaveText('Before');
  await line.evaluate((el) => {
    const r = document.createRange();
    if (!el.firstChild) throw new Error('Missing annotation');
    r.selectNodeContents(el.firstChild);
    const s = document.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  });
  await page.keyboard.press('Backspace');
  await expect.poll(current).toMatchObject({ highlights: [{ comment: '' }] });
  await expect(editor).not.toContainText('Before');
  await page.keyboard.type('Retyped');
  await toggle.click();
  await expect(input).toHaveValue('Retyped');
  const md = await finish();
  expect(md).toContain('[^1]: Retyped');
  expect(md).not.toContain('Before');
});
test('Notebook multiline comments survive the single-line list view', async ({
  context,
  extensionPage
}) => {
  const { editor, toggle, finish } = await openEditedArticle(context, extensionPage, 'Origin');
  const note = '[^1]: First\n    Second';
  await editor.fill('==First highlight==[^1]\n\n' + note);
  await toggle.click();
  expect(await finish()).toContain(note);
});
test('Notebook keyboard select all includes the last Markdown delimiter', async ({
  context,
  extensionPage
}) => {
  const { editor, page, finish } = await openEditedArticle(context, extensionPage);
  await editor.fill('# Intro\n\n中文🙂\n\n**tail**');
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText('Replacement');
  expect(await finish()).toBe('Replacement');
});
test('Notebook ordinary MIME lists persist and Cancel discards a rejected edit', async ({
  context,
  extensionPage
}) => {
  const { editor, panel, current } = await openEditedArticle(context, extensionPage);
  const text = 'Accepted formats: data:image/png, data:image/jpeg, and others.';
  await editor.fill(text);
  await expect.poll(current).toMatchObject({ notebook: text });
  await editor.fill(oversizedNotebookText());
  const backup = panel.locator('.session-notebook-sheet textarea');
  await expect(backup).toBeVisible();
  // The backdrop also requests a close. A rejected draft must survive that
  // implicit action, even if the prior revision has already been saved.
  const busy = await panel.evaluate((host) => {
    let root = host.shadowRoot?.querySelector('.session-notebook-editor');
    if (!root) throw new Error('Missing editor');
    while (root.parentElement) root = root.parentElement;
    root.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    return host.getAttribute('data-session-recovery');
  });
  expect(busy).toBe('busy');
  await expect(editor).toBeEditable();
  expect((await backup.inputValue()).endsWith(' END')).toBe(true);
  await panel.locator('[data-action-id="reader:cancel"]').click();
  await expect(panel).toHaveCount(0);
  await expect.poll(current).toBeUndefined();
});
async function openEditableTimestamp(context: BrowserContext, extensionPage: Page) {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    YOUTUBE_URL,
    youtubeFixtureHtml()
  );
  await openVideoPanelFromControlBar(page, 'Original message', { captureScreenshotEnabled: false });
  await expandVideoPanel(page);
  const panel = page.locator('#aiob-video-panel'),
    toggle = panel.locator('.session-notebook-toggle'),
    editor = panel.locator('.session-notebook-editor'),
    input = panel.locator('[data-capture-input]').first();
  await panel.locator('.export-destination-row summary').click();
  await panel.locator('[data-destination-id="downloads"]').click();
  await toggle.click();
  await expect(editor).toContainText('Original message');
  const link = editor.locator('.session-notebook-link').first();
  const finish = async () => {
    await panel.locator('[data-action-id="video:finish"]').click();
    const file = () =>
      extensionPage.evaluate(
        async () =>
          (await chrome.downloads.search({ state: 'complete' })).find((f) =>
            f.filename.endsWith('.md')
          )?.filename
      );
    await expect.poll(file).toBeTruthy();
    return readNotebookDownload(await file());
  };
  const current = async () => (await recoveryDrafts(extensionPage, page.url()))[0]?.record.payload;
  return { page, tabId, panel, toggle, editor, input, current, finish, link };
}
test('Notebook appends a multiline repeated suffix to one visible timestamp through undo and export', async ({
  context,
  extensionPage
}) => {
  const { page, link, editor, current, toggle, input, finish } = await openEditableTimestamp(
    context,
    extensionPage
  );
  const value = 'Original message + review\nOriginal message';
  await link.evaluate((el) => {
    const text = el.nextSibling;
    if (!text?.textContent) throw new Error('Missing comment');
    el.ownerDocument.getSelection()?.collapse(text, text.textContent.length);
  });
  await page.keyboard.insertText(' + review\nOriginal message');
  await expect.poll(current).toMatchObject({ captures: [{ comment: value }] });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(current).toMatchObject({ captures: [{ comment: 'Original message' }] });
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(current).toMatchObject({ captures: [{ comment: value }] });
  await expect(editor.locator('.session-notebook-link')).toHaveCount(1);
  await toggle.click();
  await expect(input).toHaveValue(value);
  const markdown = await finish();
  expect(markdown.match(/\[\d+:\d{2}\]\(/gu)).toHaveLength(1);
  expect(markdown.split(') ').at(-1)).toBe(value);
});

test('Notebook leaves a numbered same-URL link unowned when hiding and undoing a timestamp', async ({
  context,
  extensionPage
}) => {
  const { page, editor, toggle, link, input, finish, tabId, current } = await openEditableTimestamp(
    context,
    extensionPage
  );
  const url = await link.getAttribute('href');
  const time = await link.textContent();
  const hand = '1. [' + time + '](' + url + ') handwritten';
  const text = 'Preserve this line\n' + hand;
  await toggle.click();
  await input.fill(text);
  await input.press('Tab');
  await toggle.click();
  const links = editor.locator('.session-notebook-link');
  const owned = editor.locator('a[data-notebook-capture-id]');
  await expect(links).toHaveCount(2);
  const id = await input.getAttribute('data-capture-input');
  if (!id) throw new Error('Missing capture id');
  await expect(links.first()).toHaveAttribute('data-notebook-capture-id', id);
  await expect(owned).toHaveCount(1);
  await link.focus();
  await link.press('Backspace');
  await link.press('Backspace');
  await expect(links).toHaveCount(1);
  await expect(owned).toHaveCount(0);
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(links.first()).toHaveAttribute('data-notebook-capture-id', id);
  await expect(owned).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(links).toHaveCount(1);
  await expect(owned).toHaveCount(0);
  await toggle.click();
  await expect(input).toHaveValue(text);
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await expandVideoPanel(page);
  await expect(input).toHaveValue(text);
  await toggle.click();
  await expect(links).toHaveCount(1);
  await expect(owned).toHaveCount(0);
  const restored = (await current()) as VideoSessionDraftPayloadShape;
  expect(restored.captures).toMatchObject([{ id, notebookTimestampHidden: true }]);
  expect(restored.notebook).toContain(text);
  expect(restored.notebookBase).toContain(text);
  expect((await finish()).split('\n\n').at(-1)).toBe(text);
});

test('Notebook hidden timestamp comment list change', async ({ context, extensionPage }) => {
  const { page, editor, toggle, link, input, finish } = await openEditableTimestamp(
    context,
    extensionPage
  );
  await link.focus();
  await link.press('Backspace');
  await link.press('Backspace');
  await expect(link).toHaveCount(0);
  const line = editor.locator('.notebook-line').filter({ hasText: 'Original message' }).first();
  await editor.focus();
  await line.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const s = document.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  });
  await page.keyboard.insertText(' added');
  await expect(editor).toContainText('added');
  await toggle.click();
  const list = await input.inputValue();
  await input.fill('Corrected');
  await input.press('Enter');
  const md = await finish();
  expect(list).toContain('added');
  expect(md).toContain('Corrected');
  expect(md).not.toContain('Original message');
});
test('Notebook video edit timestamp comment via plain keyboard without leading space', async ({
  context,
  extensionPage
}) => {
  const { editor, page, toggle, input, link, finish } = await openEditableTimestamp(
    context,
    extensionPage
  );
  await link.evaluate((el) => {
    const r = document.createRange();
    if (!el.nextSibling) throw new Error('Missing timestamp text');
    r.selectNodeContents(el.nextSibling);
    const s = document.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  });
  await page.keyboard.insertText('Notebook correction');
  await expect(editor).toContainText('Notebook correction');
  await toggle.click();
  const list = await input.inputValue();
  await input.fill('Last update');
  await input.press('Enter');
  const md = await finish();
  expect(list).toBe('Notebook correction');
  expect(md).toContain('Last update');
});
test('Notebook undo generated timestamp removal', async ({ context, extensionPage }) => {
  const { page, editor, link, finish, current, toggle, input } = await openEditableTimestamp(
    context,
    extensionPage
  );
  await link.focus();
  await link.press('Backspace');
  await link.press('Backspace');
  await expect(link).toHaveCount(0);
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(link).toBeVisible();
  await expect.poll(current).toMatchObject({ notebook: expect.stringContaining('[0:00]') });
  await toggle.click();
  await input.fill('after undo');
  await input.press('Enter');
  const md = await finish();
  expect(md).toContain('[0:00]');
  expect(md).toContain('after undo');
  expect(md).not.toContain('Original message');
});
for (const shape of ['legacy', 'detached', 'current'])
  test(
    'Notebook new explicit highlight after ' + shape + ' restore',
    async ({ context, extensionPage }) => {
      const { editor, page, tabId, toggle, panel, finish, current } = await openEditedArticle(
        context,
        extensionPage
      );
      await editor.fill('User retained original prose');
      await expect.poll(current).toMatchObject({ notebook: 'User retained original prose' });
      const url = page.url();
      await page.goto('about:blank');
      await expect
        .poll(async () => (await recoveryDrafts(extensionPage, url))[0]?.record.status)
        .toBe('restorable');
      const key = (await recoveryDrafts(extensionPage, url))[0]?.key;
      if (!key) throw new Error('Missing restorable draft');
      await extensionPage.evaluate(
        async ({ key, shape }) => {
          const record = (await chrome.storage.local.get(key))[key];
          if (
            !record ||
            typeof record !== 'object' ||
            !('payload' in record) ||
            !record.payload ||
            typeof record.payload !== 'object'
          )
            throw new Error('Missing stored notebook');
          const p = record.payload;
          if (shape === 'legacy') {
            Object.assign(p, {
              notebook: 'User retained original prose',
              notebookBase:
                '==First highlight==\n\nOther paragraphs which are long enough for article parsing and still remain in the article after edits.'
            });
            Reflect.deleteProperty(p, 'notebookMeta');
          }
          if (shape === 'detached') {
            Object.assign(p, { notebookBase: '', notebookMeta: { reader: true, detached: true } });
          }
          await chrome.storage.local.set({ [key]: record });
        },
        { key, shape }
      );
      await page.goto(url);
      await injectContentRuntime(extensionPage, tabId);
      await expect(panel).toHaveCount(1);
      await toggle.click();
      await expect(editor).toContainText('User retained original prose');
      await editor.press('End');
      if (shape !== 'legacy') await page.keyboard.insertText(' new words');
      await toggle.click();
      await addSecondAnnotation(page, extensionPage, tabId, panel, 'New annotation');
      const md = await finish();
      expect(md).toContain('New annotation');
      expect(md).toContain('Other paragraphs');
    }
  );

test('Notebook video cancel removes a previously owned draft after quota rejection', async ({
  context,
  extensionPage
}) => {
  const { panel, editor, current } = await openEditableTimestamp(context, extensionPage);
  await editor.fill('Preceding video draft');
  await expect.poll(current).toMatchObject({ notebook: 'Preceding video draft' });
  await editor.fill(oversizedNotebookText());
  const backup = panel.locator('.session-notebook-sheet textarea');
  await expect(backup).toBeVisible();
  // The backdrop also requests a close. A rejected draft must survive that
  // implicit action, even if the prior revision has already been saved.
  const busy = await panel.evaluate((host) => {
    let root = host.shadowRoot?.querySelector('.session-notebook-editor');
    if (!root) throw new Error('Missing editor');
    while (root.parentElement) root = root.parentElement;
    root.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    return host.getAttribute('data-session-recovery');
  });
  expect(busy).toBe('busy');
  await expect(editor).toBeEditable();
  expect((await backup.inputValue()).endsWith(' END')).toBe(true);
  await panel.locator('[data-action-id="video:cancel"]').click();
  await expect(panel).toHaveCount(0);
  await expect.poll(current).toBeUndefined();
});

async function addSecondAnnotation(
  page: Page,
  extensionPage: Page,
  tabId: number,
  panel: Locator,
  comment: string
) {
  await page.evaluate(() => {
    const r = document.createRange();
    const node = document.querySelector('article p:last-child')?.firstChild;
    if (!node) throw new Error('Missing second paragraph');
    r.setStart(node, 0);
    r.setEnd(node, 16);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  });
  await extensionPage.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
    tabId
  );
  await page.locator('[data-action-id="reader"]').click();
  const inputs = panel.locator('textarea[data-highlight-input]');
  await expect(inputs).toHaveCount(2);
  await inputs.last().fill(comment);
  await inputs.last().press('Enter');
  await expect(inputs.last()).toHaveValue(comment);
}

installedTest(
  'installed notebook typing, caret placement, undo and reopen preserve the complete Markdown',
  { tag: '@recovery/notebook/undo-reopen' },
  async ({ context, extensionPage }) => {
    const { editor, page, tabId, toggle, finish, current } = await openEditedArticle(
      context,
      extensionPage
    );
    await editor.fill('intro **bold** suffix');
    await editor.evaluate((el) => {
      const start = el.firstElementChild?.firstChild;
      if (!start) throw new Error('Missing first line');
      el.ownerDocument.getSelection()?.collapse(start, 0);
    });
    await page.keyboard.type('PRE: ');
    await editor.evaluate((el) => {
      const end = el.lastElementChild?.lastChild;
      if (!end?.textContent) throw new Error('Missing suffix');
      el.ownerDocument.getSelection()?.collapse(end, end.textContent.length);
    });
    const lines = [
      '# Heading',
      '- **bold** and *italic* end',
      '> quote ==note== here',
      '~~remove~~ \x60code\x60 tail',
      '- [site](https://example.com) ok',
      '---',
      'plain'
    ];
    for (const line of lines) {
      await page.keyboard.press('Enter');
      await page.keyboard.type(line);
    }
    await page.keyboard.insertText('中文🙂');
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    const text = ['PRE: intro **bold** suffix', ...lines].join('\n') + '中文🙂';
    await expect.poll(current).toMatchObject({ notebook: text });
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await toggle.click();
    await expect(editor).toBeFocused();
    expect(await finish()).toBe(text);
  }
);

installedTest(
  'installed notebook keeps manual citations separate through list edits and reload',
  { tag: '@recovery/notebook/manual-citations' },
  async ({ context, extensionPage }) => {
    const { page, tabId, editor, toggle, input, finish, current } = await openEditedArticle(
      context,
      extensionPage
    );
    await editor.fill('==First highlight==\n\nMy citation[^1]\n\n[^1]: My book');
    await toggle.click();
    await input.fill('From list');
    await input.press('Enter');
    await toggle.click();
    await expect(editor).toBeFocused();
    const row = editor.locator('.notebook-annotation');
    await expect(row).toHaveText('From list');
    await row.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.keyboard.insertText('Changed via notebook');
    await expect.poll(current).toMatchObject({ highlights: [{ comment: 'Changed via notebook' }] });
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await expect(input).toHaveValue('Changed via notebook');
    await input.fill('Last decision');
    await input.press('Enter');
    const saved = await finish();
    expect(saved).toContain('==First highlight==[^2]');
    expect(saved).toContain('My citation[^1]');
    expect(saved).toContain('[^1]: My book');
    expect(saved).toContain('[^2]: Last decision');
    expect(saved.match(/\[\^1\]:/gu)).toHaveLength(1);
  }
);

installedTest(
  'installed notebook reserves authored numbers when a new selection is added',
  { tag: '@recovery/notebook/authored-numbers' },
  async ({ context, extensionPage }) => {
    const { editor, toggle, panel, page, tabId, current, finish } = await openEditedArticle(
      context,
      extensionPage
    );
    const own = 'My notes [^1]\n\n[^1]: Book title';
    await editor.fill(own);
    await expect.poll(current).toMatchObject({ notebook: own });
    await toggle.click();
    await addSecondAnnotation(page, extensionPage, tabId, panel, 'My annotation');
    await expect
      .poll(current)
      .toMatchObject({ highlights: [{ comment: '' }, { comment: 'My annotation' }] });
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await toggle.click();
    await expect(editor).toBeFocused();
    const md = await finish();
    expect(md).toContain(own);
    expect(md).toContain('==Other paragraphs== [^2]');
    expect(md).toContain('[^2]: My annotation');
  }
);

installedTest(
  'installed notebook keeps a locally edited mark linked to its annotation',
  { tag: '@recovery/notebook/linked-mark' },
  async ({ context, extensionPage }) => {
    const { page, input, toggle, editor, finish } = await openEditedArticle(
      context,
      extensionPage,
      'Initial'
    );
    await editor
      .locator('mark')
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      });
    await page.keyboard.insertText('Edited highlight');
    await toggle.click();
    await input.fill('Latest');
    await input.press('Enter');
    const md = await finish();
    expect(md).toContain('==Edited highlight==[^1]');
    expect(md).toContain('[^1]: Latest');
    expect(md).not.toContain('Initial');
  }
);

installedTest(
  'installed notebook leaves fenced image and annotation examples literal',
  { tag: '@recovery/notebook/fenced-examples' },
  async ({ context, extensionPage }) => {
    const { editor, toggle, input, finish } = await openEditedArticle(
      context,
      extensionPage,
      'Before'
    );
    const literal =
      '~~~~md\n**literal**\n~~~\n[^1]: Before\n![diagram.png](aiob-attachment:ai-image-' +
      'a'.repeat(64) +
      ')\n~~~~';
    await editor.fill(literal + '\n\n==First highlight==[^1]\n\n[^1]: Before');
    await expect(editor.locator('img,strong')).toHaveCount(0);
    await expect(editor).toContainText('**literal**');
    await toggle.click();
    await input.fill('After');
    await input.press('Enter');
    const md = await finish();
    expect(md).toContain(literal);
    expect(md).toContain('[^1]: After');
  }
);

installedTest(
  'installed notebook blocks edits while waiting for a delayed list submission',
  { tag: '@recovery/notebook/pending-list' },
  async ({ context, extensionPage }) => {
    const { editor, page, input, toggle, tabId } = await openEditedArticle(
      context,
      extensionPage,
      'Initial'
    );
    await toggle.click();
    await interceptRecoveryReply(extensionPage, tabId, 'save', 'delay');
    try {
      await input.fill('Updated');
      await input.press('Enter');
      await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'save');
      await toggle.click();
      await expect(editor).toHaveAttribute('aria-busy', 'true');
      await expect(editor).not.toBeEditable();
    } finally {
      await releaseRecoveryReply(extensionPage, tabId);
    }
    await expect(editor).toBeFocused();
    await expect(editor).toBeEditable();
    await expect(editor).toContainText('Updated');
  }
);

installedTest(
  'installed notebook clears and replaces the last clipping while a save reply is pending',
  { tag: '@recovery/notebook/pending-save' },
  async ({ context, extensionPage }) => {
    const { editor, toggle, panel, page, current, tabId, finish } = await openEditedArticle(
      context,
      extensionPage
    );
    await editor.fill('Previous');
    await expect.poll(current).toMatchObject({ notebook: 'Previous' });
    await toggle.click();
    await panel.locator('[data-action-id="reader:delete"]').click();
    await toggle.click();
    await expect(editor).toBeFocused();
    await interceptRecoveryReply(extensionPage, tabId, 'save', 'delay');
    try {
      await editor.fill('Earlier save');
      await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'save');
      await editor.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.insertText('New words');
    } finally {
      await releaseRecoveryReply(extensionPage, tabId);
    }
    await expect.poll(current).toMatchObject({ notebook: 'New words', highlights: [] });
    expect(await finish()).toBe('New words');
  }
);

installedTest(
  'installed notebook late timestamp acknowledgement leaves the user-selected editor focused',
  { tag: '@recovery/notebook/timestamp-focus' },
  async ({ context, extensionPage }) => {
    const { page, panel, tabId, toggle, input, current } = await openEditableTimestamp(
      context,
      extensionPage
    );
    await toggle.click();
    const inputs = panel.locator('[data-capture-input]');
    await expect(inputs).toHaveCount(1);
    await expect.poll(current).toMatchObject({ destination: { kind: 'downloads' } });
    await interceptRecoveryReply(extensionPage, tabId, 'save', 'delay');
    try {
      await panel.locator('[data-role="add-btn"]').click();
      await expect(inputs).toHaveCount(2);
      await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'save');
      await input.focus();
      await expect(input).toBeFocused();
    } finally {
      await releaseRecoveryReply(extensionPage, tabId);
    }
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    await page.keyboard.insertText(' stays on the first row');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(/stays on the first row/u);
    await expect(inputs.last()).toHaveValue('');
    await expect
      .poll(async () => JSON.stringify(await current()))
      .toContain('stays on the first row');
  }
);

installedTest(
  'installed notebook serializes replacement text behind a delayed deletion acknowledgement',
  { tag: '@recovery/notebook/pending-deletion' },
  async ({ context, extensionPage }) => {
    const { editor, toggle, panel, page, current, tabId, finish } = await openEditedArticle(
      context,
      extensionPage
    );
    await editor.fill('Before clearing');
    await expect.poll(current).toMatchObject({ notebook: 'Before clearing' });
    await toggle.click();
    await panel.locator('[data-action-id="reader:delete"]').click();
    await toggle.click();
    await expect(editor).toBeFocused();
    await interceptRecoveryReply(extensionPage, tabId, 'removeExact', 'delay');
    try {
      await editor.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'removeExact');
      await page.keyboard.insertText('Replacement after removal');
      // Hold the acknowledgement beyond the 150 ms autosave debounce.
      await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));
    } finally {
      await releaseRecoveryReply(extensionPage, tabId);
    }
    await expect
      .poll(current)
      .toMatchObject({ notebook: 'Replacement after removal', highlights: [] });
    expect(await finish()).toBe('Replacement after removal');
  }
);

test('compressible notebook text above 512 KiB survives a reader reload and export', async ({
  context,
  extensionPage
}) => {
  const { page, tabId, editor, current, toggle, finish } = await openEditedArticle(
    context,
    extensionPage
  );
  const text = '超'.repeat(180000) + ' END';
  await editor.fill(text);
  await expect.poll(current).toMatchObject({ compressedComments: expect.any(String) });
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await toggle.click();
  await expect.poll(async () => (await editor.innerText()).trim() === text).toBe(true);
  expect((await finish()).includes(text)).toBe(true);
});

test('hands a redo to the same draft on reload before the committed undo save callback', async ({
  context,
  extensionPage
}) => {
  const { page, editor, toggle, link, tabId, current, finish } = await openEditableTimestamp(
    context,
    extensionPage
  );
  const owned = editor.locator('a[data-notebook-capture-id]');
  const payload = async () => {
    const draft = await current();
    if (
      !draft ||
      !('captures' in draft) ||
      !Array.isArray(draft.captures) ||
      !('notebook' in draft)
    )
      throw Error('Missing persisted notebook');
    return { captures: draft.captures, notebook: draft.notebook };
  };
  const id = await link.getAttribute('data-notebook-capture-id');
  expect(id).toBeTruthy();
  await link.focus();
  await link.press('Backspace');
  await link.press('Backspace');
  // The first durable capture can precede its notebook. Let the poll
  // observe that intermediate state, then use strict reads from here on.
  await expect
    .poll(async () => {
      const draft = await current();
      return {
        captures: draft && 'captures' in draft ? draft.captures : undefined,
        hasNote:
          !!draft &&
          'notebook' in draft &&
          typeof draft.notebook === 'string' &&
          draft.notebook.includes('Original message')
      };
    })
    .toMatchObject({ captures: [{ id, notebookTimestampHidden: true }], hasNote: true });
  const [hidden] = await recoveryDrafts(extensionPage, page.url());
  await interceptRecoveryReply(extensionPage, tabId, 'save', 'delay');
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'save');
  const [undo] = await recoveryDrafts(extensionPage, page.url());
  expect(undo.key).toBe(hidden.key);
  expect(undo.record.revision).toBe(Number(hidden.record.revision) + 1);
  expect((await payload()).captures[0]).not.toHaveProperty('notebookTimestampHidden');
  expect((await payload()).notebook).toContain(') Original message');
  await expect(owned).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(owned).toHaveCount(0);
  await page.reload();
  await injectContentRuntime(extensionPage, tabId);
  await expandVideoPanel(page);
  const drafts = await recoveryDrafts(extensionPage, page.url());
  expect(drafts.map((d) => d.key)).toEqual([undo.key]);
  expect(drafts[0].record.revision).toBeGreaterThan(Number(undo.record.revision));
  await toggle.click();
  await expect(editor).toContainText('Original message');
  await expect(owned).toHaveCount(0);
  expect(await payload()).toMatchObject({ captures: [{ id, notebookTimestampHidden: true }] });
  expect((await finish()).split('\n\n').at(-1)).toBe('Original message');
  expect(
    await extensionPage.evaluate(() => chrome.downloads.search({ state: 'complete' }))
  ).toHaveLength(1);
});
