import type { VideoSessionDraftPayloadShape } from '../../src/content/video/sessionDrafts';
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  injectContentRuntime,
  openFixtureWithRuntime,
  selectFixtureText
} from './utils/contentRuntime';
import { installedTest, testWithExtension as test } from './utils/extensionFixture';
import { createOptionsFixture } from './utils/extensionOptions';
import {
  openVideoPanelFromControlBar,
  expandVideoPanel,
  youtubeFixtureHtml,
  YOUTUBE_URL,
  installVideoScreenshotProbe,
  readVideoScreenshotProbe,
  releasePendingVideoScreenshotBlobs
} from './utils/videoListenerScopeHarness';
import {
  interceptRecoveryReply,
  recoveryDrafts,
  releaseRecoveryReply,
  prepareRecoverySession
} from './utils/sessionRecoveryHarness';

test.beforeEach(prepareRecoverySession);

// Playwright includes the entire value in both fill and keyboard.insertText step titles.
// Keep Chromium's native edit and input events, without copying the payload into the report.
async function fillLargeNotebook(editor: Locator, text: string) {
  await expect(editor).toBeEditable();
  await editor.selectText();
  await expect(editor).toBeFocused();
  const page = editor.page();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.insertText', { text });
  } finally {
    await cdp.detach();
  }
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
  await fillLargeNotebook(editor, tooLarge);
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

async function openEditedArticle(
  context: BrowserContext,
  extensionPage: Page,
  comment = '',
  selection = 'First highlight'
) {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://session-notebook.test/recheck',
    `<title>Book</title><article><p id="selectable">${selection}</p><p>Other paragraphs which are long enough for article parsing and still remain in the article after edits.</p></article>`,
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
  await fillLargeNotebook(editor, oversizedNotebookText());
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
  await fillLargeNotebook(editor, oversizedNotebookText());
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

for (const sample of [
  { name: 'compressible notebook text above 512 KiB', size: 180000, selection: 'First highlight' },
  { name: 'a smaller notebook with a large clipping', size: 170000, selection: '摘'.repeat(3000) }
]) {
  test(sample.name + ' survives a reader reload and export', async ({ context, extensionPage }) => {
    const { page, tabId, editor, current, toggle, finish } = await openEditedArticle(
      context,
      extensionPage,
      '',
      sample.selection
    );
    const text = '超'.repeat(sample.size) + ' END';
    await fillLargeNotebook(editor, text);
    await expect.poll(current).toMatchObject({ compressedComments: expect.any(String) });
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await toggle.click();
    await expect.poll(async () => (await editor.innerText()).trim() === text).toBe(true);
    expect((await finish()).includes(text)).toBe(true);
  });
}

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

async function verifySingleNotebookDownload(page: Page, extensionPage: Page) {
  await expect.poll(() => recoveryDrafts(extensionPage, page.url())).toHaveLength(0);
  expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(1);
}

for (const size of [164000, 168000, 170000, 176000]) {
  installedTest(
    `Reader replaces a ${size}-character annotation in the notebook and reopens both versions`,
    { tag: `@recovery/notebook/replacement/${size}` },
    async ({ context, extensionPage }) => {
      const { editor, panel, input, toggle, page, tabId, current, finish } =
        await openEditedArticle(context, extensionPage, '', '摘'.repeat(3000));
      const original = '评'.repeat(size);
      await toggle.click();
      await input.focus();
      await fillLargeNotebook(input, original);
      expect((await input.inputValue()) === original).toBe(true);
      await input.press('Enter');
      await toggle.click();
      await expect.poll(async () => (await editor.innerText()).includes(original)).toBe(true);
      const replacement = 'Keep just this line';
      await editor.fill(replacement);
      const backup = panel.locator('.session-notebook-sheet textarea');
      await expect
        .poll(async () => {
          if (await backup.isVisible()) return 'over budget';
          const draft = await current();
          return draft && 'notebook' in draft && draft.notebook === replacement
            ? 'durable'
            : 'waiting';
        })
        .toBe('durable');
      await expect(backup).toBeHidden();
      await page.reload();
      await injectContentRuntime(extensionPage, tabId);
      await expect.poll(async () => (await input.inputValue()) === original).toBe(true);
      await toggle.click();
      await expect(editor).toHaveText(replacement);
      if (size === 170000) {
        await toggle.click();
        await addSecondAnnotation(page, extensionPage, tabId, panel, 'New annotation');
        await toggle.click();
        await expect(editor).toContainText('New annotation');
        const md = await finish();
        expect(md).toContain(replacement);
        expect(md).toContain('==Other paragraphs== [^2]');
        expect(md.match(/\[\^2\]: New annotation/gu)).toHaveLength(1);
        expect(md).not.toContain('评');
        expect(md).not.toContain('摘');
      } else {
        expect(await finish()).toBe(replacement);
      }
      await verifySingleNotebookDownload(page, extensionPage);
    }
  );
}

installedTest(
  'Reader stores a large note mentioning the attachment protocol as plain text',
  { tag: '@recovery/notebook/literal' },
  async ({ context, extensionPage }) => {
    const { editor, toggle, page, tabId, current, finish } = await openEditedArticle(
      context,
      extensionPage,
      '',
      '摘'.repeat(3000)
    );
    const note = 'Protocol aiob-attachment: in plain text. ' + '文'.repeat(170000);
    await fillLargeNotebook(editor, note);
    await expect.poll(current).toMatchObject({ compressedComments: expect.any(String) });
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await toggle.click();
    await expect.poll(async () => (await editor.innerText()).trim() === note).toBe(true);
    expect((await finish()) === note).toBe(true);
    await verifySingleNotebookDownload(page, extensionPage);
  }
);
