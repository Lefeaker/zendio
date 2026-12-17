import type { ClipResultResponse, VaultRouterConfig } from '../../src/shared/types';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { testWithDownloads as test } from './utils/extensionFixture';
import { configureSink, patchSinkOptions, type Destination } from './utils/exportTitleSinks';
import { expect } from '@playwright/test';
import { openFixtureWithRuntime, injectContentRuntime } from './utils/contentRuntime';
import { createOptionsFixture, type StoredOptionsFixture } from './utils/extensionOptions';
import {
  bilibiliFixtureHtml,
  youtubeFixtureHtml,
  installPlaybackFixture,
  startVideoMode,
  expandVideoPanel,
  submitControlBarNote
} from './utils/videoListenerScopeHarness';

const platforms: Array<'bilibili' | 'youtube'> = ['bilibili', 'youtube'];
const destinations: Destination[] = ['downloads', 'local', 'rest'];
const modes: Array<'article' | 'reading-full' | 'reading-highlights' | 'fragment'> = [
  'article',
  'reading-full',
  'reading-highlights',
  'fragment'
];

destinations.forEach((destination) => {
  test(`same-second long literal title and custom template retain both fragments in ${destination}`, async ({
    context,
    extensionPage
  }, testInfo) => {
    const title = `Literal $& {yyyy} ${'A'.repeat(180)}`;
    const paragraphs = [
      'First captured paragraph must survive the next save.',
      'Second captured paragraph belongs in another note.'
    ];
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      'https://example.com/long-title',
      `<html><head><title>${title}</title></head><body><article><p id="first">${paragraphs[0]}</p><p id="second">${paragraphs[1]}</p></article></body></html>`,
      createOptionsFixture({ selectionTriggerMode: 'disabled' })
    );
    const sink = await configureSink(extensionPage, destination, testInfo.outputPath('downloads'));
    try {
      await patchSinkOptions(extensionPage, [
        { path: ['templates', 'fragment'], value: 'Fragments/prefix-{slug}-{HHmmss}.md' }
      ]);
      await page.reload();
      // Fix Date only: real timers and production save/confirmation paths continue to run.
      await page.clock.setFixedTime(new Date());
      await injectContentRuntime(extensionPage, tabId, { waitForReady: true });
      for (const [index, id] of ['first', 'second'].entries()) {
        await page.locator(`#${id}`).evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(range);
        });
        await extensionPage.evaluate(
          (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
          tabId
        );
        const clipper = page.locator('[data-stitch-surface="clipper"]');
        const preview = await clipper.locator('.export-destination-path').first().textContent();
        await clipper.locator('[data-action-id="clip"]').click();
        await expect.poll(() => sink.list('Fragments')).toHaveLength(index + 1);
        expect(await sink.list('Fragments')).toContain(path.posix.basename(preview ?? ''));
        await expect(clipper).not.toBeVisible();
      }
      const filenames = await sink.list('Fragments');
      const bodies: string[] = [];
      for (const filename of filenames) {
        expect(filename).toContain('$&-{yyyy}');
        expect(filename).toMatch(
          /^prefix-.*-\d{4}-\d{2}-\d{2}t\d{2}_\d{2}_\d{2}-op_[a-z0-9]{6,24}-\d{6}\.md$/u
        );
        expect(filename.length).toBeLessThanOrEqual(180);
        const body = await sink.read(`Fragments/${filename}`);
        expect(body).toContain(title);
        bodies.push(body);
      }
      for (const paragraph of paragraphs)
        expect(bodies.some((body) => body.includes(paragraph))).toBe(true);
    } finally {
      await sink.close();
    }
  });
});

for (const vaultId of ['default', 'default-vault', 'downloads', 'primary-vault']) {
  test(`removed explicit Reader vault ${vaultId} writes nowhere until the user reselects`, async ({
    context,
    extensionPage
  }, testInfo) => {
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      'https://example.com/explicit-target',
      '<html><head><title>Explicit target</title></head><body><p id="selected">Keep this reading highlight after the selected vault disappears.</p></body></html>',
      createOptionsFixture({ selectionTriggerMode: 'disabled' })
    );
    const sink = await configureSink(extensionPage, 'rest', testInfo.outputPath('downloads'));
    try {
      const router = await extensionPage.evaluate(async () => {
        const { options } = await chrome.storage.sync.get<{
          options: StoredOptionsFixture & { vaultRouter: VaultRouterConfig };
        }>('options');
        return options.vaultRouter;
      });
      await patchSinkOptions(extensionPage, [
        {
          path: ['vaultRouter'],
          value: {
            ...router,
            defaultVaultId: vaultId,
            vaults: router.vaults.map((vault) => ({ ...vault, id: vaultId }))
          }
        }
      ]);
      await page.reload();
      await injectContentRuntime(extensionPage, tabId, { waitForReady: true });
      await page.locator('#selected').evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      });
      await extensionPage.evaluate(
        (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
        tabId
      );
      await page.locator('[data-stitch-surface="clipper"] [data-action-id="reader"]').click();
      await page.locator('.export-destination-summary').click();
      await page.locator(`[data-destination-id="vault:${encodeURIComponent(vaultId)}"]`).click();
      await patchSinkOptions(extensionPage, [
        {
          path: ['vaultRouter'],
          value: {
            ...router,
            defaultVaultId: 'replacement',
            vaults: router.vaults.map((vault) => ({
              ...vault,
              id: 'replacement',
              name: 'Replacement'
            }))
          }
        }
      ]);
      await expect(page.locator('[data-destination-id="vault:replacement"]')).toHaveCount(1);
      await expect(page.locator('.export-destination-label')).toHaveText('Title Test');
      await page.locator('[data-role="export-btn"]').click();
      await expect(
        page.getByText('Check the content and save destination, then try again.', { exact: true })
      ).toBeVisible();
      expect(sink.writeAttempts).toBe(0);
      await expect(page.locator('[data-role="highlight-item"]')).toHaveCount(1);
      await page
        .locator('#aiob-support-prompt .resource-modal-overlay')
        .click({ position: { x: 3, y: 3 } });
      await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
      await page.locator('.export-destination-summary').click();
      await page.locator('[data-destination-id="vault:replacement"]').click();
      await page.locator('[data-role="export-btn"]').click();
      expect(await sink.read('Reading/explicit-target.md', true)).toContain(
        'Keep this reading highlight'
      );
      expect(sink.writeAttempts).toBe(1);
    } finally {
      await sink.close();
    }
  });
}

platforms.forEach((platform) => {
  destinations.forEach((destination) => {
    test(`${platform}: late video title reaches ${destination}`, async ({
      context,
      extensionPage
    }, testInfo) => {
      const downloadDirectory = testInfo.outputPath('downloads');
      const url =
        platform === 'bilibili'
          ? 'https://www.bilibili.com/video/BV1gyEd6xEyu/'
          : 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
      const html = (platform === 'bilibili' ? bilibiliFixtureHtml() : youtubeFixtureHtml())
        .replace(/<title>[^<]*<\/title>/, '<title></title>')
        .replace(/(<h1[^>]*>)[^<]*(<\/h1>)/, '$1$2');
      const { page, tabId } = await openFixtureWithRuntime(context, extensionPage, url, html);
      const sink = await configureSink(extensionPage, destination, downloadDirectory);
      try {
        await page.reload();
        await injectContentRuntime(extensionPage, tabId);
        await installPlaybackFixture(extensionPage, tabId, true);
        await startVideoMode(extensionPage, tabId);
        await expandVideoPanel(page);
        await page.locator('[data-role="add-btn"]').click();
        await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
        const title =
          platform === 'bilibili' ? '视频 标题：延迟加载' : 'YouTube Actual Video Title';
        await page.locator('h1').evaluate((heading, nextTitle) => {
          heading.textContent = nextTitle;
        }, title);
        await page.locator('[data-role="finish-btn"]').click();
        const filename =
          platform === 'bilibili' ? '视频-标题：延迟加载.md' : 'youtube-actual-video-title.md';
        const markdown = await sink.read(`Video/${filename}`);
        expect(markdown).toContain(`title: "${title}"`);
        expect(markdown).toContain('0:42');
        expect(markdown).not.toContain('title: "Bilibili Video"');
        expect(markdown).not.toContain('title: "YouTube Video"');
      } finally {
        await sink.close();
      }
    });
  });
});

platforms.forEach((platform) => {
  modes.forEach((mode) => {
    destinations.forEach((destination) => {
      test(`${platform}: ${mode} title reaches ${destination}`, async ({
        context,
        extensionPage
      }, testInfo) => {
        const title = `${platform} Article Title`;
        const paragraph =
          'Selected article paragraph with enough useful text to identify the exported content.';
        const url =
          platform === 'bilibili'
            ? 'https://www.bilibili.com/read/cv123456/'
            : 'https://www.youtube.com/post/title-fixture';
        const { page, tabId } = await openFixtureWithRuntime(
          context,
          extensionPage,
          url,
          `<html><head><title>${title}</title></head><body><article><h1>${title}</h1><p id="selected">${paragraph}</p><p>${'Further article content. '.repeat(40)}</p></article></body></html>`,
          createOptionsFixture(
            { selectionTriggerMode: 'disabled' },
            { exportMode: mode === 'reading-full' ? 'full' : 'highlights' }
          )
        );
        const sink = await configureSink(
          extensionPage,
          destination,
          testInfo.outputPath('downloads')
        );
        try {
          await page.reload();
          await injectContentRuntime(extensionPage, tabId, { waitForReady: true });
          await expect(page.locator('html')).toHaveAttribute('data-aiob-content-runtime', 'true');
          if (mode !== 'article') {
            await page.locator('#selected').evaluate((element) => {
              const range = document.createRange();
              range.selectNodeContents(element);
              window.getSelection()?.removeAllRanges();
              window.getSelection()?.addRange(range);
            });
          }
          await extensionPage.evaluate(
            ({ tabId, action }) => chrome.tabs.sendMessage(tabId, { action }),
            { tabId, action: mode === 'article' ? 'clipFull' : 'clipSelection' }
          );
          const clipper = page.locator('[data-stitch-surface="clipper"]');
          if (mode.startsWith('reading')) {
            await clipper.locator('[data-action-id="reader"]').click();
            const highlight = page.locator('[data-role="highlight-item"]');
            await expect(highlight).toHaveCount(1);
            await expect(highlight).toContainText('Selected article paragraph');
            await page.locator('[data-role="export-btn"]').click();
          } else if (mode === 'fragment') {
            await clipper.locator('[data-action-id="clip"]').click();
          }
          const directory =
            mode === 'article' ? 'Articles' : mode === 'fragment' ? 'Fragments' : 'Reading';
          const markdown = await sink.read(
            `${directory}/${platform}-article-title.md`,
            mode !== 'article'
          );
          expect(markdown).toContain(title);
          expect(markdown).toContain(paragraph);
          expect(markdown).not.toMatch(/title: "(?:Bilibili|YouTube) Video"/);
        } finally {
          await sink.close();
        }
      });
    });
  });
});

platforms.forEach((platform) => {
  test(`${platform}: control-bar capture honors explicit Downloads and the current title`, async ({
    context,
    extensionPage
  }, testInfo) => {
    const url =
      platform === 'bilibili'
        ? 'https://www.bilibili.com/video/BV1gyEd6xEyu/'
        : 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    const { page, tabId } = await openFixtureWithRuntime(
      context,
      extensionPage,
      url,
      platform === 'bilibili' ? bilibiliFixtureHtml() : youtubeFixtureHtml()
    );
    const sink = await configureSink(
      extensionPage,
      'explicit-downloads',
      testInfo.outputPath('downloads')
    );
    try {
      await page.reload();
      await injectContentRuntime(extensionPage, tabId);
      await installPlaybackFixture(extensionPage, tabId, true);
      await submitControlBarNote(page, 'Control-bar note survives export', {
        captureScreenshotEnabled: false
      });
      await expandVideoPanel(page);
      await page.locator('.export-destination-summary').click();
      await page.locator('.export-destination-option[data-destination-id="downloads"]').click();
      const title = `${platform} Renamed Video`;
      await page.locator('h1').evaluate((heading, value) => {
        heading.textContent = value;
      }, title);
      await page.locator('[data-role="finish-btn"]').click();
      const markdown = await sink.read(`Video/${platform}-renamed-video.md`);
      expect(markdown).toContain(`title: "${title}"`);
      expect(markdown).toContain('Control-bar note survives export');
    } finally {
      await sink.close();
    }
  });
});

test('Reader keeps its real draft after an uncertain REST result and explicitly saves again', async ({
  context,
  extensionPage
}, testInfo) => {
  const title = 'Reader Retry Boundary';
  const paragraph = 'This highlighted evidence and its comment must survive a failed REST write.';
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://example.com/reader-save-retry',
    `<html><head><title>${title}</title></head><body><article><h1>${title}</h1><p id="selected">${paragraph}</p><p>${'Further source evidence. '.repeat(40)}</p></article></body></html>`,
    createOptionsFixture({ selectionTriggerMode: 'disabled' }, { exportMode: 'highlights' })
  );
  const sink = await configureSink(extensionPage, 'rest', testInfo.outputPath('downloads'));
  try {
    await page.reload();
    await injectContentRuntime(extensionPage, tabId, { waitForReady: true });
    await page.locator('#selected').evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    const response: unknown = await extensionPage.evaluate(
      (id) => chrome.tabs.sendMessage(id, { action: 'clipSelection' }),
      tabId
    );
    expect(response).toMatchObject({ success: true });
    await page.locator('[data-stitch-surface="clipper"] [data-action-id="reader"]').click();
    const highlight = page.locator('[data-role="highlight-item"]');
    await expect(highlight).toHaveCount(1);
    sink.setWriteStatus(500);
    await page.locator('[data-role="export-btn"]').click();
    await expect.poll(() => sink.writeAttempts).toBeGreaterThan(0);
    await expect(page.locator('[data-role="export-btn"]')).toBeEnabled();
    await expect(highlight).toContainText(paragraph);
    const drafts = await extensionPage.evaluate(async () =>
      Object.entries(await chrome.storage.local.get(null)).filter(
        ([key]) => key.startsWith('aiob.sessionDraft.') && !key.includes('.index.')
      )
    );
    expect(JSON.stringify(drafts)).toContain(paragraph);
    expect(sink.files.size).toBe(0);
    await expect(page.locator('#aiob-support-prompt .task-progress-track')).toHaveClass(
      /is-failure/
    );
    await page
      .locator('#aiob-support-prompt .resource-modal-overlay')
      .click({ position: { x: 8, y: 8 } });
    await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
    const attempts = sink.writeAttempts;
    await page.locator('[data-role="export-btn"]').click();
    await expect(page.locator('[data-session-export-notice="reader"]')).toContainText('unknown');
    expect(sink.writeAttempts).toBe(attempts);
    sink.setWriteStatus(200);
    await page.locator('[data-export-recovery="save-again"]').click();
    const markdown = await sink.read('Reading/reader-retry-boundary.md', true);
    expect(markdown).toContain(paragraph);
    await expect(highlight).toHaveCount(0);
    expect(sink.files.size).toBe(1);
  } finally {
    await sink.close();
  }
});

test('Downloads completes the real files and references uniquified screenshots on repeated export', async ({
  extensionPage
}, testInfo) => {
  const sink = await configureSink(extensionPage, 'downloads', testInfo.outputPath('downloads'));
  try {
    const payload = {
      markdown: '# Download collision\n![Screenshot](aiob-attachment:collision)',
      title: 'Download Collision',
      type: 'video',
      meta: {
        url: 'https://example.com/video',
        exportDestination: { kind: 'downloads' },
        attachments: [
          {
            id: 'collision',
            fileName: 'same-shot.jpg',
            mimeType: 'image/jpeg',
            content: { encoding: 'base64', data: 'YWFh', byteLength: 3 }
          }
        ]
      }
    };
    const first = await extensionPage.evaluate(
      (payload) =>
        chrome.runtime.sendMessage<
          { type: 'CLIP_RESULT'; payload: typeof payload },
          ClipResultResponse
        >({ type: 'CLIP_RESULT', payload }),
      payload
    );
    const second = await extensionPage.evaluate(
      (payload) =>
        chrome.runtime.sendMessage<
          { type: 'CLIP_RESULT'; payload: typeof payload },
          ClipResultResponse
        >({ type: 'CLIP_RESULT', payload }),
      payload
    );
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    if (!first.success || !second.success) throw new Error('Download save was not acknowledged');
    expect(second.filePath).not.toBe(first.filePath);
    const markdown = await fs.readFile(second.filePath, 'utf8');
    const reference = markdown.match(/!\[Screenshot\]\(([^)]+)\)/)?.[1];
    expect(reference).toBe('same-shot%20%281%29.jpg');
    if (!reference) throw new Error('Saved Markdown has no screenshot reference');
    expect(
      await fs.readFile(
        path.join(path.dirname(second.filePath), decodeURIComponent(reference)),
        'utf8'
      )
    ).toBe('aaa');
    expect(await fs.readdir(testInfo.outputPath('downloads'))).toHaveLength(4);
  } finally {
    await sink.close();
  }
});
