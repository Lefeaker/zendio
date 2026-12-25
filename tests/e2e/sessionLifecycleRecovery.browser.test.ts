import {
  clearVideoScreenshotCacheIndexedDb,
  readVideoScreenshotCacheIndexedDbSummary
} from './utils/videoScreenshotCacheIndexedDb';
import { VIDEO_SCREENSHOT_CACHE_MESSAGE } from '../../src/shared/videoScreenshotCache/messages';
import type { VideoSessionDraftPayloadShape } from '../../src/content/video/sessionDrafts';
import { readSessionExportAttempt } from '../../src/shared/sessionDrafts/exportAttempt';
import { configureSink, patchSinkOptions } from './utils/exportTitleSinks';
import { LEARNING_PROGRESS_KEY } from '../../src/shared/learningProgress';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  injectContentRuntime,
  openFixturePage,
  openFixtureWithRuntime,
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
  openRecoveryArticle,
  recoveryDrafts,
  releaseRecoveryReply,
  prepareRecoverySession
} from './utils/sessionRecoveryHarness';

test.beforeEach(prepareRecoverySession);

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
  // Configure the sink before the first navigation. Only the post-interruption
  // reload is part of the recovery scenario.
  await seedOptions(extensionPage);
  if (typeof faultAt === 'function') await faultAt();
  const page = await openFixturePage(context, url, youtubeFixtureHtml());
  const tabId = await findCurrentTabId(extensionPage, url);
  await injectContentRuntime(extensionPage, tabId, { waitForReady: true });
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
  await expect(page.locator('[data-role="capture-item"]')).toHaveCount(2);
  await expandVideoPanel(page);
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

for (const destination of ['downloads', 'local', 'rest'] as const) {
  installedTest(
    'worker interruption after durable attachment before acknowledgement in ' + destination,
    { tag: `@recovery/interruption/${destination}` },
    async ({ context, extensionPage }, testInfo) => {
      let configured: Awaited<ReturnType<typeof configureSink>> | undefined;
      try {
        const { page, tabId, url } = await test.step('prepare', () =>
          openTwoAttachmentRecoveryVideo(context, extensionPage, async () => {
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
          }));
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
        await test.step('submit', async () => {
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
        });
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
        await test.step('durable', async () => {
          await expect.poll(inspect).toEqual(bytes);
        });
        const [draft] = await recoveryDrafts(extensionPage, url);
        if (!draft?.record.lease) throw new Error('Missing interrupted draft lease');
        const previousLease = draft.record.lease.leaseId;
        const attempt =
          'exportAttempt' in draft.record.payload
            ? readSessionExportAttempt(draft.record.payload.exportAttempt)
            : undefined;
        expect(attempt?.outcome).toBe('unknown');
        expect(await worker.evaluate(() => 'interruptedWorker' in globalThis)).toBe(true);
        // This persistent test profile owns its only extension worker.
        await test.step('stop', async () => {
          const cdp = await context.newCDPSession(extensionPage);
          await cdp.send('ServiceWorker.enable');
          await cdp.send('ServiceWorker.stopAllWorkers');
          await cdp.detach();
        });
        await test.step('reload', async () => {
          await page.reload();
        });
        await test.step('inject', () => injectContentRuntime(extensionPage, tabId));
        // Reload drives recovery. Chromium can reuse the worker target while its
        // script restarts, so check the new execution context before timing the notice.
        await test.step('worker', async () => {
          const resumed = context
            .serviceWorkers()
            .find((candidate) => candidate.url() === worker.url());
          if (!resumed) throw new Error('Worker did not restart');
          expect(await resumed.evaluate(() => 'interruptedWorker' in globalThis)).toBe(false);
        });
        await test.step('notice', async () => {
          await expect(page.locator('[data-session-export-notice="video"]')).toContainText(
            'unknown',
            { timeout: 15000 }
          );
        });
        await test.step('verify', async () => {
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
          expect(claimed?.record.lease?.leaseId).not.toBe(previousLease);
          await page.locator('[data-action-id="video:finish"]').click();
          expect((await recoveryDrafts(extensionPage, url))[0]?.key).toBe(draft.key);
          expect(await inspect()).toEqual(bytes);
          if (destination === 'rest') expect(sink.writeAttempts).toBe(1);
          if (destination !== 'downloads')
            expect(await sink.readBytes('Video/interrupted.md')).toBeNull();
        });
      } finally {
        await test.step('close', async () => {
          await configured?.close();
        });
      }
    }
  );
}

// A successful download may present the support dialog after the simulated
// lost reply. Dismiss it through the real backdrop only when it appears,
// including between typing and clicking a recovery choice.
async function handleLateSupportPrompt(page: Page) {
  const backdrop = page.locator('#aiob-support-prompt .resource-modal-overlay');
  await page.addLocatorHandler(backdrop, async () => {
    await backdrop.click({ position: { x: 3, y: 3 } });
  });
  // A second export owns a new progress dialog. Do not intercept it while
  // checking that the editor closed and the output really reached disk.
  return () => page.removeLocatorHandler(backdrop);
}

async function openDraftForDownload(
  mode: 'reader' | 'video',
  context: BrowserContext,
  extensionPage: Page,
  holdInitialSave: boolean | 'pending' = false
) {
  const url =
    mode === 'reader'
      ? 'https://session-recovery.test/last-input'
      : YOUTUBE_URL + '&recovery=last-input';
  let page: Page;
  let tabId: number;
  if (mode === 'reader') {
    page = await context.newPage();
    tabId = await openRecoveryReader(page, extensionPage, url, holdInitialSave);
  } else {
    ({ page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      url,
      youtubeFixtureHtml()
    ));
    if (holdInitialSave)
      await interceptRecoveryReply(
        extensionPage,
        tabId,
        'save',
        holdInitialSave === 'pending' ? 'pending' : 'delay'
      );
    await openVideoPanelFromControlBar(page, 'Initial video note', {
      captureScreenshotEnabled: false
    });
    await expandVideoPanel(page);
  }
  const panel = page.locator('#aiob-' + mode + '-panel');
  const destination = panel.locator('.export-destination-row');
  await destination.locator('summary').click();
  await destination.locator('[data-destination-id="downloads"]').click();
  const row = panel
    .locator(mode === 'reader' ? '[data-highlight-input]' : '[data-capture-input]')
    .first();
  async function typeDraft(text: string) {
    await row.fill(text);
    await expect(row).toHaveValue(text);
    await expect
      .poll(async () => JSON.stringify(await recoveryDrafts(extensionPage, url)))
      .toContain(text);
  }
  const downloads = () => extensionPage.evaluate(() => chrome.downloads.search({}));
  async function readOutput(previousId?: number) {
    const files = await downloads();
    expect(files).toHaveLength(previousId === undefined ? 1 : 2);
    const output = files.find((item) => item.id !== previousId);
    if (!output?.filename) throw new Error('Missing Markdown output');
    expect(output.state).toBe('complete');
    return { id: output.id, markdown: await readFile(output.filename, 'utf8') };
  }
  async function verifyFinished(text: string, previousId?: number) {
    await expect(page.locator('#aiob-' + mode + '-panel')).toHaveCount(0);
    await expect.poll(async () => (await recoveryDrafts(extensionPage, url)).length).toBe(0);
    const { markdown } = await readOutput(previousId);
    expect(markdown).toContain(text);
    return markdown;
  }
  async function reopen(close: boolean) {
    if (close) {
      await page.close();
      page = await context.newPage();
      if (mode === 'reader') await openRecoveryArticle(page, url);
      else await page.goto(url);
    } else await page.reload();
    await injectContentRuntime(extensionPage, await findCurrentTabId(extensionPage, url));
    if (mode === 'video') await expandVideoPanel(page);
    const restored = page
      .locator(mode === 'reader' ? '[data-highlight-input]' : '[data-capture-input]')
      .first();
    await expect(restored).toBeVisible();
    return { row: restored, finish: page.locator('[data-action-id="' + mode + ':finish"]') };
  }
  if (!holdInitialSave) await typeDraft('Initial list edit');

  return {
    page,
    tabId,
    row,
    finish: panel.locator('[data-action-id="' + mode + ':finish"]'),
    typeDraft,
    reopen,
    readOutput,
    verifyFinished
  };
}

for (const shortcut of ['Control+Enter', 'Meta+Enter']) {
  installedTest(
    'Reader exports an unsubmitted list edit via ' + shortcut,
    { tag: '@recovery/export/reader/' + (shortcut === 'Meta+Enter' ? 'meta' : 'control') },
    async ({ context, extensionPage }) => {
      const { row, page, verifyFinished } = await openDraftForDownload(
        'reader',
        context,
        extensionPage
      );
      if (shortcut === 'Meta+Enter') await row.press('Tab');
      await page.keyboard.press(shortcut);
      await verifyFinished('Initial list edit');
    }
  );
}

interface WriteScenario {
  reason: string;
  fault: Parameters<typeof interceptRecoveryReply>[3];
  operation?: 'save' | 'renewLease';
  renewals?: number;
  next?: 'only' | 'exit' | 'wait' | 'live';
}

for (const mode of ['reader', 'video'] as const) {
  const writes: WriteScenario[] = [
    { reason: 'io', fault: 'storage' },
    { reason: 'io-live', fault: 'storage', next: 'live' },
    { reason: 'offline', fault: 'offline' },
    { reason: 'first-pending', fault: 'pending' },
    { reason: 'renew-lost', fault: 'lose', operation: 'renewLease', next: 'live' },
    { reason: 'renew-lost-exit', fault: 'lose', operation: 'renewLease' },
    { reason: 'renew-io', fault: 'storage', operation: 'renewLease' },
    { reason: 'io-held-only', fault: 'storage-held', next: 'only' },
    { reason: 'io-replied-only', fault: 'storage', next: 'only' },
    { reason: 'pending-only', fault: 'pending', next: 'only' },
    { reason: 'saved-held-only', fault: 'delay', next: 'only' },
    { reason: 'io-renew-exit', fault: 'storage', renewals: mode === 'reader' ? 2 : 1 },
    { reason: 'io-renew-live', fault: 'storage', renewals: 1, next: 'live' },
    {
      reason: 'offline-renew-wait',
      fault: 'offline',
      renewals: mode === 'video' ? 2 : 1,
      next: 'wait'
    }
  ];
  for (const { reason, fault, operation = 'save', renewals = 0, next = 'exit' } of writes) {
    installedTest(
      mode + ' preserves the last input across ' + reason,
      { tag: '@recovery/write/' + mode + '/' + reason },
      async ({ context, extensionPage }) => {
        const first = reason === 'first-pending';
        const { page, tabId, row, reopen, verifyFinished } = await openDraftForDownload(
          mode,
          context,
          extensionPage,
          first ? 'pending' : false
        );
        const url = page.url();
        const records = () => recoveryDrafts(extensionPage, url);
        const initialDrafts = await records();
        const [initial] = initialDrafts;
        const html = page.locator('html');
        const id = await row.getAttribute(
          mode === 'reader' ? 'data-highlight-input' : 'data-capture-input'
        );
        if (!id) throw Error('Missing draft row');
        const comment = (text: string) => ({ commentDrafts: { [id]: text } });
        const owner = { tabId, frameId: 0 };
        const original = 'Initial list edit';
        const submitted = 'Failed draft A';
        const successor = 'Next draft B';
        const continued = 'Next draft C';
        const marker = {
          delay: operation,
          lose: operation,
          pending: 'pending',
          offline: 'offline',
          storage: 'STORAGE_FAILURE',
          'storage-held': 'STORAGE_FAILURE_HELD'
        }[fault];
        if (!first) {
          expect(initialDrafts).toHaveLength(1);
          expect(initial.record.lease?.leaseId).toBeTruthy();
          expect(initial.record.lease?.owner).toMatchObject(owner);
          expect(initial.record.payload).toMatchObject(comment(original));
          await interceptRecoveryReply(
            extensionPage,
            tabId,
            operation,
            fault,
            renewals ? initial.key : undefined
          );
          if (operation === 'save') await row.fill(submitted);
        }
        // Only the real 10 s renewal timer needs extra time.
        await expect(html).toHaveAttribute(
          'data-recovery-fault',
          marker,
          operation === 'renewLease' ? { timeout: 15000 } : {}
        );
        const afterFault = await records();
        const sameLease = {
          key: initial?.key,
          record: { status: 'active', lease: { leaseId: initial?.record.lease?.leaseId, owner } }
        };
        if (first) expect(afterFault).toHaveLength(0);
        else {
          expect(afterFault).toMatchObject([sameLease]);
          const committed = fault === 'lose' || fault === 'delay';
          expect(afterFault[0].record.revision).toBe(initial.record.revision + Number(committed));
          if (fault === 'delay')
            expect(afterFault[0].record.payload).toMatchObject(comment(submitted));
          else {
            expect(afterFault[0].record.payload).toMatchObject(comment(original));
            expect(JSON.stringify(afterFault[0].record.payload)).not.toContain(submitted);
          }
          if (operation === 'save') await expect(row).toHaveValue(submitted);
        }
        let revision = afterFault[0]?.record.revision ?? 0;
        for (let count = 1; count <= renewals; count++) {
          await expect(html).toHaveAttribute('data-recovery-renewals', String(count), {
            timeout: 15000
          });
          const acknowledged = Number(await html.getAttribute('data-recovery-renewed-revision'));
          expect(acknowledged).toBeGreaterThan(revision);
          const renewed = await records();
          expect(renewed).toMatchObject([sameLease]);
          revision = renewed[0].record.revision;
          expect(revision).toBeGreaterThanOrEqual(acknowledged);
          // A live retry may already have committed A. Do not require a fixed revision.
          console.log('Draft renewal', { mode, reason, count, acknowledged, revision });
          await expect(row).toHaveValue(submitted);
        }
        let latest = submitted;
        if (next !== 'only') {
          latest = successor;
          await row.fill(successor);
          await expect(row).toHaveValue(successor);
        }
        // Read back B independently. A later edit C can mask a failed retry.
        if (next === 'live' || next === 'wait') {
          for (const value of next === 'live' ? [successor, continued] : [successor]) {
            if (value === continued) {
              await row.fill(continued);
              await expect(row).toHaveValue(continued);
            }
            await expect
              .poll(async () => (await records())[0]?.record.payload)
              .toMatchObject(comment(value));
            const active = await records();
            expect(active).toMatchObject([sameLease]);
            expect(active[0].record.revision).toBeGreaterThan(revision);
            revision = active[0].record.revision;
            expect(active[0].record.payload).toMatchObject(comment(value));
            latest = value;
          }
        }
        const restored = await reopen(false);
        await expect(restored.row).toHaveValue(latest);
        const after = await records();
        expect(after).toHaveLength(1);
        if (!first) expect(after[0].key).toBe(initial.key);
        expect(after[0].record.status).toBe('active');
        expect(after[0].record.revision).toBeGreaterThan(revision);
        expect(after[0].record.lease?.owner).toMatchObject(owner);
        expect(after[0].record.lease?.leaseId).toBeTruthy();
        expect(after[0].record.lease?.leaseId).not.toBe(initial?.record.lease?.leaseId);
        expect(after[0].record.payload).toMatchObject(comment(latest));
        await restored.finish.click();
        const markdown = await verifyFinished(latest);
        for (const stale of [original, 'Initial video note', submitted, successor, continued])
          if (stale !== latest) expect(markdown).not.toContain(stale);
      }
    );
  }
}

for (const mode of ['reader', 'video'] as const) {
  installedTest(
    mode + ' protects the list while Finish awaits the last comment save',
    { tag: '@recovery/export/' + mode + '/busy' },
    async ({ context, extensionPage }) => {
      const { row, page, finish, tabId, verifyFinished } = await openDraftForDownload(
        mode,
        context,
        extensionPage
      );
      await interceptRecoveryReply(extensionPage, tabId, 'save', 'delay');
      await finish.click();
      try {
        await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'save');
        await expect(row).toBeVisible();
        await expect(row).not.toBeEditable();
        await expect(finish).toBeDisabled();
        await page.keyboard.press('Control+Enter');
        await page.keyboard.press('Escape');
        await expect(finish).toBeDisabled();
      } finally {
        await releaseRecoveryReply(extensionPage, tabId);
      }
      await verifyFinished('Initial list edit');
    }
  );

  const retained = mode === 'video' ? 'browserListenerScope' : 'A durable highlight';
  for (const route of ['instant', 'clear', 'lines', 'notebook', 'switch-back'] as const) {
    installedTest(
      mode + ' exports only the last list input through ' + route,
      { tag: '@recovery/export/' + mode + '/' + route },
      async ({ context, extensionPage }) => {
        const { page, row, finish, verifyFinished } = await openDraftForDownload(
          mode,
          context,
          extensionPage
        );
        const value =
          route === 'clear'
            ? ''
            : route === 'lines'
              ? 'First line\nFinal line'
              : 'Unsubmitted annotation';
        await row.fill(value);
        await expect(row).toHaveValue(value);
        if (route === 'notebook' || route === 'switch-back') {
          const toggle = page.locator('.session-notebook-toggle');
          await toggle.click();
          await expect(page.locator('.session-notebook-editor')).toContainText(value);
          if (route === 'switch-back') {
            await toggle.click();
            await expect(row).toHaveValue(value);
          }
        }
        await finish.click();
        const md = await verifyFinished(value.split('\n')[0] || retained);
        if (route === 'lines') expect(md).toContain('Final line');
        expect(md).not.toContain('Initial list edit');
        expect(md).not.toContain('Initial video note');
      }
    );
  }

  for (const recovery of ['save-again', 'clear-again', 'confirm-edited'] as const) {
    installedTest(
      recovery === 'save-again'
        ? mode + ' saves the latest unsubmitted edit on explicit save-again'
        : mode +
            ' preserves later edits when the export reply is lost and the user selects ' +
            recovery,
      { tag: '@recovery/export/' + mode + '/' + recovery },
      async ({ context, extensionPage }) => {
        const { page, finish, tabId, row, typeDraft, readOutput, verifyFinished } =
          await openDraftForDownload(mode, context, extensionPage);
        const operation = mode === 'reader' ? 'CLIP_RESULT' : 'videoClip';
        await interceptRecoveryReply(extensionPage, tabId, operation, 'lose');
        await finish.click();
        await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', operation);
        const again = page.locator('[data-export-recovery="save-again"]');
        await expect(again).toBeVisible();
        const first = await readOutput();
        expect(first.markdown).toContain('Initial list edit');
        const stopHandling = await handleLateSupportPrompt(page);
        const latest = 'Changed after missing reply';
        if (recovery === 'clear-again') await row.fill('');
        else await typeDraft(latest);
        if (recovery === 'confirm-edited') {
          await page.locator('[data-export-recovery="confirm-saved"]').click();
          await expect(row).toHaveValue(latest);
          await expect(page.locator('[data-session-export-notice]')).toContainText('changed');
          expect((await readOutput()).id).toBe(first.id);
          await finish.click();
        } else await again.click();
        await stopHandling();
        const second = await verifyFinished(
          recovery === 'clear-again' ? retained : latest,
          first.id
        );
        expect(second).not.toContain('Initial list edit');
        expect(second).not.toContain('Initial video note');
      }
    );
  }
}

for (const mode of ['reader', 'video'] as const) {
  for (const edit of ['revert', 'replace', 'queue']) {
    const nested = edit === 'queue';
    for (const action of nested ? ['blur', 'finish'] : ['focus', 'blur', 'finish', 'failure']) {
      installedTest(
        mode + ' keeps the latest input through ' + edit + ' followed by ' + action,
        { tag: '@recovery/edit/' + mode + '/' + edit + '/' + action },
        async ({ context, extensionPage }) => {
          const { page, row, tabId, finish, verifyFinished, reopen } = await openDraftForDownload(
            mode,
            context,
            extensionPage
          );
          const original = 'Initial list edit';
          const middle = 'Queued second edit';
          const latest = nested ? middle : edit === 'revert' ? original : 'Replacement after queue';
          let revision = 0;
          const html = page.locator('html');
          await interceptRecoveryReply(extensionPage, tabId, 'save', 'delay');
          await row.press('Enter');
          try {
            await expect(html).toHaveAttribute('data-recovery-fault', 'save');
            if (nested)
              revision = (await recoveryDrafts(extensionPage, page.url()))[0].record.revision;
            await row.fill(middle);
            await row.press('Enter');
            if (nested) {
              await row.fill(original);
              await row.press('Enter');
            }
            await row.fill(latest);
            await expect(row).toHaveValue(latest);
            if (action === 'finish') {
              await finish.click();
              await expect(finish).toBeDisabled();
            } else if (action !== 'focus') {
              await row.press('Tab');
              await expect(row).not.toBeFocused();
            }
            if (action === 'failure') {
              await html.evaluate((el) => el.removeAttribute('data-recovery-fault'));
              await interceptRecoveryReply(extensionPage, tabId, 'save', 'lose');
            }
          } finally {
            await releaseRecoveryReply(extensionPage, tabId);
          }
          if (action !== 'finish') {
            if (action === 'failure')
              await expect(html).toHaveAttribute('data-recovery-fault', 'save');
            const id = await row.getAttribute(
              mode === 'reader' ? 'data-highlight-input' : 'data-capture-input'
            );
            if (!id) throw new Error('Missing edited row');
            await expect
              .poll(async () => {
                const record = (await recoveryDrafts(extensionPage, page.url()))[0]?.record;
                // An earlier autosave can also contain the first value. Observe both queued commits.
                if (nested && record?.revision < revision + 2) return;
                return record?.payload;
              })
              .toMatchObject({
                [mode === 'reader' ? 'highlights' : 'captures']: [
                  { comment: nested ? original : middle }
                ],
                commentDrafts: { [id]: latest }
              });
            await expect(row).toHaveValue(latest);
            if (action === 'blur') {
              const restored = await reopen(false);
              await expect(restored.row).toHaveValue(latest);
              await restored.row.focus();
            }
            if (action === 'failure') await row.press('Enter');
            await finish.click();
          }
          const markdown = await verifyFinished(latest);
          if (!nested) expect(markdown).not.toContain(middle);
          if (latest !== original) expect(markdown).not.toContain(original);
          expect(markdown).not.toContain('Initial video note');
        }
      );
    }
  }
  for (const first of ['enter', 'autosave', 'ordinary', 'initial']) {
    for (const action of first === 'initial' ? ['close'] : ['reload', 'close']) {
      for (const size of first === 'initial' ? ['short'] : ['short', 'long']) {
        installedTest(
          mode + ' restores the ' + size + ' edit on ' + action + ' during ' + first,
          { tag: '@recovery/exit/' + mode + '/' + first + '/' + action + '/' + size },
          async ({ context, extensionPage }) => {
            const { page, tabId, row, reopen, verifyFinished } = await openDraftForDownload(
              mode,
              context,
              extensionPage,
              first === 'initial'
            );
            const url = page.url();
            if (first === 'enter' || first === 'autosave') {
              await interceptRecoveryReply(extensionPage, tabId, 'save', 'delay');
              if (first === 'enter') await row.press('Enter');
              else await row.fill('Autosaved first');
            }
            if (first !== 'ordinary')
              await expect(page.locator('html')).toHaveAttribute('data-recovery-fault', 'save');
            const [before] = await recoveryDrafts(extensionPage, url);
            expect(before.record.lease).toBeDefined();
            if (first === 'initial') expect(before.record.revision).toBe(1);
            const latest =
              'Next-edit-' + (size === 'short' ? 'short' : '测'.repeat(180000)) + '-end';
            await row.selectText();
            const cdp = await context.newCDPSession(page);
            try {
              await cdp.send('Input.insertText', { text: latest });
            } finally {
              await cdp.detach();
            }
            expect((await row.inputValue()) === latest).toBe(true);
            // Do not release held replies. Only the next document can finish.
            const restored = await reopen(action === 'close');
            const recovered = await restored.row.inputValue();
            expect(
              recovered === latest,
              'Restored ' + recovered.length + ' chars starting with ' + recovered.slice(0, 24)
            ).toBe(true);
            const drafts = await recoveryDrafts(extensionPage, url);
            expect(drafts).toHaveLength(1);
            expect(drafts[0].key).toBe(before.key);
            expect(drafts[0].record.revision).toBeGreaterThan(before.record.revision);
            expect(drafts[0].record.lease).toBeDefined();
            expect(drafts[0].record.lease?.leaseId).not.toBe(before.record.lease?.leaseId);
            if (size === 'long')
              expect(drafts[0].record.payload).toHaveProperty('compressedComments');
            else expect(JSON.stringify(drafts[0].record.payload)).toContain(latest);
            await restored.finish.click();
            const markdown = await verifyFinished(latest);
            expect(markdown).not.toContain('Initial list edit');
            expect(markdown).not.toContain('Autosaved first');
            expect(markdown).not.toContain('Initial video note');
          }
        );
      }
    }
  }
}

for (const mode of ['reader', 'video'] as const) {
  for (const scenario of [
    'unknown-export',
    'lost-save',
    'lost-close',
    'renewal',
    'cancel',
    'script',
    'default-event',
    'cached'
  ]) {
    installedTest(
      `${mode} keeps the latest edit across ${scenario} and reopen`,
      { tag: `@recovery/handoff/${mode}/${scenario}` },
      async ({ context, extensionPage }) => {
        const { page, tabId, row, finish, reopen, verifyFinished, readOutput } =
          await openDraftForDownload(mode, context, extensionPage);
        const html = page.locator('html');
        const records = () => recoveryDrafts(extensionPage, page.url());
        const [initial] = await records();
        let previousId: number | undefined;
        let stopHandling: (() => Promise<void>) | undefined;
        if (scenario === 'unknown-export') {
          const operation = mode === 'reader' ? 'CLIP_RESULT' : 'videoClip';
          await interceptRecoveryReply(extensionPage, tabId, operation, 'lose');
          await finish.click();
          await expect(html).toHaveAttribute('data-recovery-fault', operation);
          await expect(page.locator('[data-export-recovery="save-again"]')).toBeVisible();
          const first = await readOutput();
          expect(first.markdown).toContain('Initial list edit');
          previousId = first.id;
          stopHandling = await handleLateSupportPrompt(page);
        }
        const operation = scenario === 'renewal' ? 'renewLease' : 'save';
        await interceptRecoveryReply(
          extensionPage,
          tabId,
          operation,
          scenario.startsWith('lost-') ? 'lose' : 'delay'
        );
        if (operation === 'save') await row.fill('Intermediate value');
        // One actual renewal is scheduled after 10s. Other operations retain
        // the default assertion deadline.
        await expect(html).toHaveAttribute(
          'data-recovery-fault',
          operation,
          operation === 'renewLease' ? { timeout: 15000 } : {}
        );
        const [before] = await records();
        expect(before.record.revision).toBeGreaterThan(initial.record.revision);
        if (operation === 'save')
          expect(JSON.stringify(before.record.payload)).toContain('Intermediate value');
        const close = scenario === 'lost-close';
        const draft = close ? 'Last edit ' + '长'.repeat(180000) : 'Most recent edit';
        if (close) {
          await row.selectText();
          const cdp = await context.newCDPSession(page);
          try {
            await cdp.send('Input.insertText', { text: draft });
          } finally {
            await cdp.detach();
          }
        } else await row.fill(draft);
        expect((await row.inputValue()) === draft).toBe(true);
        let expected = draft;
        if (['cancel', 'cached', 'script', 'default-event'].includes(scenario)) {
          if (scenario === 'cancel') {
            await page.evaluate(() =>
              window.addEventListener(
                'beforeunload',
                (e) => {
                  e.preventDefault();
                  e.returnValue = 'stop';
                },
                { once: true }
              )
            );
            const dialogEvent = page.waitForEvent('dialog');
            const reload = page
              .reload({ waitUntil: 'commit', timeout: 3000 })
              .catch((err: Error) => err);
            const dialog = await dialogEvent;
            expect(dialog.type()).toBe('beforeunload');
            await dialog.dismiss();
            expect(await reload).toBeInstanceOf(Error);
          } else if (scenario === 'script') {
            await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
          } else if (scenario === 'default-event') {
            const flags = await page.evaluate(() => {
              const hidden = new PageTransitionEvent('pagehide');
              window.dispatchEvent(hidden);
              window.dispatchEvent(new PageTransitionEvent('pageshow'));
              return { persisted: hidden.persisted, trusted: hidden.isTrusted };
            });
            expect(flags).toEqual({ persisted: false, trusted: false });
          } else {
            await page.evaluate(() => {
              window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
              window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
            });
          }
          await releaseRecoveryReply(extensionPage, tabId);
          await expect(row).toBeVisible();
          await expect(row).toBeEditable();
          expect(before.record.lease?.leaseId).toBeTruthy();
          let revision = before.record.revision;
          for (const value of ['Resumed first', 'Resumed second']) {
            await row.fill(value);
            await expect.poll(async () => JSON.stringify(await records())).toContain(value);
            const active = await records();
            expect(active).toHaveLength(1);
            expect(active[0].key).toBe(initial.key);
            expect(active[0].record.status).toBe('active');
            expect(active[0].record.revision).toBeGreaterThan(revision);
            revision = active[0].record.revision;
            expect(active[0].record.lease?.leaseId).toBe(before.record.lease?.leaseId);
            expected = value;
          }
        }
        if (scenario === 'renewal') {
          // Cross the 150 ms save debounce while the real renewal receipt is held.
          await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 610)));
        }
        await stopHandling?.();
        const restored = await reopen(close);
        await expect.poll(async () => (await restored.row.inputValue()) === expected).toBe(true);
        const drafts = await recoveryDrafts(extensionPage, page.url());
        if (close) expect(drafts[0].record.payload).toHaveProperty('compressedComments');
        expect(drafts).toHaveLength(1);
        expect(drafts[0].key).toEqual(initial.key);
        expect(drafts[0].record.lease?.leaseId).toBeTruthy();
        expect(drafts[0].record.lease?.leaseId).not.toEqual(before.record.lease?.leaseId);
        if (scenario === 'unknown-export') {
          const previous = before.record.payload;
          if (!('exportAttempt' in previous)) throw Error('No pending export');
          expect(previous.exportAttempt).toMatchObject({ outcome: 'unknown' });
          expect(drafts[0].record.payload).toHaveProperty('exportAttempt', previous.exportAttempt);
          await page.locator('[data-export-recovery="confirm-saved"]').click();
          await expect(page.locator('[data-session-export-notice]')).toContainText('changed');
          await expect(restored.row).toHaveValue(expected);
          expect((await readOutput()).id).toBe(previousId);
        }
        await restored.finish.click();
        const markdown = await verifyFinished(expected, previousId);
        expect(markdown).not.toContain('Intermediate value');
        expect(markdown).not.toContain('Initial list edit');
      }
    );
  }
}
