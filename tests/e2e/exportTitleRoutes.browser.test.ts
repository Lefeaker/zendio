import { legacyRoutingPages } from '../utils/legacyRoutingPages';
import { openRecoveryReader } from './utils/sessionRecoveryHarness';
import type { ClipResultResponse, RoutingRule, VaultRouterConfig } from '../../src/shared/types';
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

for (const failure of ['oversize', 'preview']) {
  test(`blocked Reader routing requires manual selection after ${failure} failure`, async ({
    page,
    extensionPage
  }, testInfo) => {
    const sink = await configureSink(extensionPage, 'rest', testInfo.outputPath('downloads'));
    try {
      const tabId = await openRecoveryReader(page, extensionPage, 'https://example.test/routing');
      const panel = page.locator('#aiob-reader-panel');
      await expect(panel.locator('.export-destination-label')).toHaveText('Title Test');
      if (failure === 'preview') {
        // Only this tab's first preview fails. The background worker stays fully functional.
        await extensionPage.evaluate(async (id) => {
          await chrome.scripting.executeScript({
            target: { tabId: id },
            func: () => {
              const original = chrome.runtime.sendMessage;
              Object.defineProperty(chrome.runtime, 'sendMessage', {
                configurable: true,
                value: (message: { type?: string }, reply: (result: unknown) => void) => {
                  if (message?.type !== 'ZENDIO_ROUTE_URL') return original(message, reply);
                  Object.defineProperty(chrome.runtime, 'sendMessage', {
                    configurable: true,
                    value: original
                  });
                  queueMicrotask(() => reply(null));
                }
              });
            }
          });
        }, tabId);
      }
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
            rules: [
              {
                id: 'legacy',
                type: 'url-pattern',
                pattern: failure === 'preview' ? '^https://example' : 'x'.repeat(4097),
                vaultId: 'default',
                priority: 1,
                enabled: true
              }
            ]
          }
        }
      ]);
      await expect(panel.locator('.export-destination-label')).toContainText(
        'Choose another destination'
      );
      await expect(panel.locator('.export-destination-option.is-selected')).toHaveCount(0);
      await panel.locator('[data-role="export-btn"]').click();
      await expect(
        page.getByText('Check the content and save destination, then try again.', { exact: true })
      ).toBeVisible();
      expect(sink.writeAttempts).toBe(0);
      await expect(panel.locator('[data-role="highlight-item"]')).toHaveCount(1);
      await page
        .locator('#aiob-support-prompt .resource-modal-overlay')
        .click({ position: { x: 3, y: 3 } });
      await expect(page.locator('#aiob-support-prompt')).toHaveCount(0);
      await panel.locator('.export-destination-summary').click();
      await panel.locator('[data-destination-id="vault:default"]').click();
      await expect(panel.locator('.export-destination-label')).toHaveText('Title Test');
      await panel.locator('[data-role="export-btn"]').click();
      expect(await sink.read('Reading/session-recovery-article.md', true)).toContain(
        'A durable highlight'
      );
      expect(await sink.list('Reading')).toHaveLength(1);
      expect(sink.writeAttempts).toBe(1);
    } finally {
      await sink.close();
    }
  });
}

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

for (const count of [100, 300]) {
  test(`paged routing survives reload and a worker selects rule ${count} before default`, async ({
    page,
    extensionPage
  }, testInfo) => {
    const sink = await configureSink(extensionPage, 'rest', testInfo.outputPath('downloads'));
    try {
      const router = await extensionPage.evaluate(async () => {
        const { options } = await chrome.storage.sync.get<{
          options: StoredOptionsFixture & { vaultRouter: VaultRouterConfig };
        }>('options');
        return options.vaultRouter;
      });
      const base = router.vaults[0];
      if (!base) throw new Error('Missing routing test vault');
      const rules: RoutingRule[] = Array.from({ length: count }, (_, i) => ({
        id: 'routing-' + i,
        vaultId: 'special',
        priority: count - i,
        enabled: true,
        type: 'url-pattern',
        pattern: i === count - 1 ? '^https?://example[.]test/docs/[0-9]+$' : '/other/' + i + '/'
      }));
      const legacy = await legacyRoutingPages({
        ...router,
        vaults: [
          base,
          { ...base, id: 'special', isDefault: false, name: 'Research', vault: 'Research', rules }
        ]
      });
      await extensionPage.evaluate(async ({ vaultRouter, pages }) => {
        const { options } = await chrome.storage.sync.get<{ options: StoredOptionsFixture }>(
          'options'
        );
        await chrome.storage.sync.set({ ...pages, options: { ...options, vaultRouter } });
      }, legacy);
      await extensionPage.reload();
      const sizes = await extensionPage.evaluate(async () => {
        const all = await chrome.storage.sync.get(null);
        return Object.keys(all)
          .filter((k) => k.startsWith('zendio.vaultRules.v1.') && all[k])
          .map((k) => new TextEncoder().encode(JSON.stringify({ [k]: all[k] })).length);
      });
      expect(sizes.length).toBeGreaterThan(1);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(8192);
      await openRecoveryReader(
        page,
        extensionPage,
        count === 100 ? 'http://example.test/docs/123' : 'https://example.test/docs/123'
      );
      const label = page.locator('#aiob-reader-panel .export-destination-label');
      await expect(label).toHaveText('Research');
      await patchSinkOptions(extensionPage, [{ path: ['vaultRouter'], value: router }]);
      await expect(label).toHaveText('Title Test');
      await expect
        .poll(() =>
          extensionPage.evaluate(
            async () =>
              (await chrome.storage.sync.get('zendio.vaultRules.v1.0'))['zendio.vaultRules.v1.0']
          )
        )
        .toBeNull();
      expect(sink.writeAttempts).toBe(0);
    } finally {
      await sink.close();
    }
  });
}

for (const race of ['none', 'inline', 'damaged']) {
  test(`a missing legacy routing page allows an explicit backup only for the original snapshot (${race})`, async ({
    extensionPage
  }, testInfo) => {
    const sink = await configureSink(extensionPage, 'rest', testInfo.outputPath('downloads'));
    try {
      const backup = await extensionPage.evaluate(async () => {
        const { options } = await chrome.storage.sync.get<{
          options: StoredOptionsFixture & { vaultRouter: VaultRouterConfig };
        }>('options');
        return options;
      });
      const legacy = await legacyRoutingPages({
        ...backup.vaultRouter,
        rules: Array.from({ length: 100 }, (_, index) => ({
          type: 'domain',
          id: 'rule-' + index,
          pattern: 'old' + index + '.test',
          enabled: true,
          priority: index,
          vaultId: 'default'
        }))
      });
      const first = 'zendio.vaultRules.v1.0';
      await extensionPage.evaluate(
        async ({ options, legacy, first }) => {
          const { vaultRouter, pages } = legacy;
          await chrome.storage.sync.set({ ...pages, options: { ...options, vaultRouter } });
          await chrome.storage.sync.remove(first);
        },
        { options: backup, legacy, first }
      );
      await extensionPage.addInitScript(
        (text) => {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { readText: () => Promise.resolve(text) }
          });
        },
        JSON.stringify({ version: 1, options: backup })
      );
      await extensionPage.goto(new URL('/options/index.html', extensionPage.url()).href);
      const restore = extensionPage.locator('[data-role="restore-routing-backup"]');
      await expect(restore).toBeVisible();
      expect(
        await extensionPage.evaluate(async () =>
          JSON.stringify((await chrome.storage.sync.get('options')).options)
        )
      ).toContain('__zendioVaultRulesV1');
      if (race !== 'none') {
        await extensionPage.evaluate(
          ({ race, backup, legacy }) => {
            const original = chrome.runtime.sendMessage.bind(chrome.runtime);
            Object.defineProperty(chrome.runtime, 'sendMessage', {
              configurable: true,
              value: (message: { command?: { kind?: string } }, reply: (value: object) => void) => {
                if (message.command?.kind !== 'replace') return original(message, reply);
                const incoming = {
                  ...backup,
                  interfaceTheme: 'dark',
                  vaultRouter: race === 'inline' ? backup.vaultRouter : legacy.vaultRouter
                };
                const first = incoming.vaultRouter.vaults[0];
                if (!first) throw Error('Expected vault');
                first.name = 'Remote change';
                void chrome.storage.sync
                  .set({ options: incoming })
                  .then(() => original(message, reply));
              }
            });
          },
          { race, backup, legacy }
        );
        await restore.click();
        await expect(extensionPage.getByRole('alert')).not.toBeEmpty();
        await expect(restore).toBeDisabled();
        const state = await extensionPage.evaluate(async () => {
          const { options } = await chrome.storage.sync.get<{
            options: { vaultRouter: VaultRouterConfig; interfaceTheme: string };
          }>('options');
          return {
            theme: options.interfaceTheme,
            name: options.vaultRouter.vaults[0]?.name,
            archived: Object.keys(
              await chrome.storage.local.get('zendio.damagedRoutingSnapshot.v1')
            )
          };
        });
        expect(state).toEqual({ theme: 'dark', name: 'Remote change', archived: [] });
        expect(sink.writeAttempts).toBe(0);
        return;
      }
      await restore.click();
      await expect(restore).toHaveCount(0);
      await extensionPage.evaluate(
        async ({ first, page }) => chrome.storage.sync.set({ [first]: page }),
        { first, page: legacy.pages[first] }
      );
      const result = await extensionPage.evaluate(async () => {
        const data = await chrome.storage.sync.get<{ options: { vaultRouter: VaultRouterConfig } }>(
          'options'
        );
        return data.options;
      });
      expect(result.vaultRouter).toMatchObject(backup.vaultRouter);
      expect(JSON.stringify(result)).not.toContain('__zendioVaultRulesV1');
      expect(sink.writeAttempts).toBe(0);
    } finally {
      await sink.close();
    }
  });
}

for (const duplicate of [false, true]) {
  test(`recovering a changed target cannot reuse an unrelated local folder (duplicate=${duplicate})`, async ({
    extensionPage,
    page
  }, testInfo) => {
    const sink = await configureSink(extensionPage, 'local', testInfo.outputPath('downloads'));
    try {
      const backup = await extensionPage.evaluate(async () => {
        const { options } = await chrome.storage.sync.get<{
          options: StoredOptionsFixture & { vaultRouter: VaultRouterConfig; rest: object };
        }>('options');
        return options;
      });
      const old = backup.vaultRouter.vaults[0];
      if (!old) throw new Error('Expected original vault');
      const replacement = { ...old, name: 'New Team', vault: 'Team-B', apiKey: 'fixture-only' };
      const source = { ...backup.vaultRouter, vaults: [duplicate ? old : replacement] };
      const legacy = await legacyRoutingPages({
        ...source,
        rules: Array.from({ length: 100 }, (_, i) => ({
          id: 'r' + i,
          vaultId: old.id,
          type: 'domain',
          pattern: 'z' + i + '.example',
          enabled: true,
          priority: i
        }))
      });
      await extensionPage.evaluate(
        async ({ backup, legacy }) => {
          await chrome.storage.sync.set({
            options: { ...backup, vaultRouter: legacy.vaultRouter },
            ...legacy.pages
          });
          await chrome.storage.sync.remove('zendio.vaultRules.v1.0');
        },
        { backup, legacy }
      );
      const options = {
        ...backup,
        rest: { ...backup.rest, vault: 'Team-B', apiKey: 'fixture-only' },
        vaultRouter: { ...source, vaults: duplicate ? [old, replacement] : [replacement] }
      };
      await extensionPage.addInitScript(
        (text) =>
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { readText: () => Promise.resolve(text) }
          }),
        JSON.stringify({ version: 1, options })
      );
      await extensionPage.goto(new URL('/options/index.html', extensionPage.url()).href);
      const restore = extensionPage.locator('[data-role="restore-routing-backup"]');
      await restore.click();
      await expect(restore).toHaveCount(0);
      await openRecoveryReader(page, extensionPage, 'https://example.test/routing');
      const panel = page.locator('#aiob-reader-panel');
      const label = panel.locator('.export-destination-label');
      await expect(label).toContainText('previous folder');
      await expect(panel.locator('.export-destination-option.is-selected')).toHaveCount(0);
      await panel.locator('[data-role="export-btn"]').click();

      await expect(
        page.getByText('Check the content and save destination, then try again.', { exact: true })
      ).toBeVisible();
      expect(sink.writeAttempts).toBe(0);
      await expect(panel.locator('[data-role="highlight-item"]')).toHaveCount(1);
      if (!duplicate) {
        await page
          .locator('#aiob-support-prompt .resource-modal-overlay')
          .click({ position: { x: 3, y: 3 } });
        await panel.locator('.export-destination-summary').click();
        await panel.locator('[data-destination-id="vault:default"]').click();
        await expect(label).toContainText('New Team');
        await panel.locator('[data-role="export-btn"]').click();
        await expect.poll(() => sink.writeAttempts).toBe(1);
        expect([...sink.files.values()][0]).toContain('A durable highlight');
      }
      expect(await sink.list('Reading')).toEqual([]);
    } finally {
      await sink.close();
    }
  });
}

test('a failed Reader settings read cannot send highlighted text to a switched vault', async ({
  page,
  extensionPage
}, testInfo) => {
  const sink = await configureSink(extensionPage, 'rest', testInfo.outputPath('downloads'));
  try {
    const tabId = await openRecoveryReader(page, extensionPage, 'https://example.test/routing');
    const panel = page.locator('#aiob-reader-panel');
    await expect(panel.locator('.export-destination-label')).toHaveText('Title Test');
    await extensionPage.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => {
          const get = chrome.storage.sync.get.bind(chrome.storage.sync);
          Object.defineProperty(chrome.storage.sync, 'get', {
            configurable: true,
            value: (keys: string | string[], reply: (data: Record<string, object>) => void) => {
              if (keys === 'options' || (Array.isArray(keys) && keys.includes('options')))
                throw new Error('simulated settings read failure');
              return get(keys, reply);
            }
          });
        }
      });
      const { options } = await chrome.storage.sync.get<{
        options: StoredOptionsFixture & { vaultRouter: VaultRouterConfig };
      }>('options');
      const current = options.vaultRouter.vaults[0];
      if (!current) throw new Error('Expected original vault');
      Object.assign(current, { name: 'New Team', vault: 'Team-B' });
      await chrome.storage.sync.set({ options });
    }, tabId);
    await panel.locator('[data-role="export-btn"]').click();
    await expect(
      page.getByText('Check the content and save destination, then try again.', { exact: true })
    ).toBeVisible();
    await expect(panel.locator('[data-role="highlight-item"]')).toHaveCount(1);
    expect(sink.writeAttempts).toBe(0);
    expect(sink.files.size).toBe(0);
  } finally {
    await sink.close();
  }
});

test('full page clip with an unverified folder requires a fresh choice and sends the original body once', async ({
  context,
  extensionPage
}, testInfo) => {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://example.com/review',
    '<html><title>Review</title><article><p>' +
      'Private fixture paragraph. '.repeat(80) +
      '</p></article></html>',
    createOptionsFixture({ selectionTriggerMode: 'disabled' })
  );
  const sink = await configureSink(extensionPage, 'local', testInfo.outputPath('downloads'));
  try {
    await extensionPage.evaluate(async () => {
      const { options } = await chrome.storage.sync.get<{
        options: { vaultRouter: VaultRouterConfig; rest: { apiKey: string } };
      }>('options');
      const first = options.vaultRouter.vaults[0];
      if (!first) throw new Error('Missing target');
      first.apiKey = options.rest.apiKey = 'changed-fixture';
      await chrome.storage.sync.set({ options });
    });
    await extensionPage.evaluate(
      (id) => chrome.tabs.sendMessage(id, { action: 'clipFull' }),
      tabId
    );
    const clipper = page.locator('[data-stitch-surface="clipper"]');
    await expect(clipper.locator('.export-destination-label')).toContainText('previous folder');
    await expect(clipper.locator('.export-destination-option.is-selected')).toHaveCount(0);
    const save = clipper.locator('[data-action-id="clip"]');
    await save.click();
    await expect(clipper.locator('.export-destination-options')).toBeVisible();
    expect(sink.writeAttempts).toBe(0);
    await page.locator('article').evaluate((node) => {
      node.textContent = 'Replacement text';
    });
    await clipper.locator('[data-destination-id="vault:default"]').click();
    await expect(clipper.locator('.export-destination-label')).toContainText('REST');
    await save.click();
    await expect.poll(() => [...sink.files.values()][0]).toContain('Private fixture paragraph.');
    expect(sink.writeAttempts).toBe(1);
    expect(await sink.list('Articles')).toEqual([]);
    expect(
      await extensionPage.evaluate(async () => (await chrome.downloads.search({})).length)
    ).toBe(0);
  } finally {
    await sink.close();
  }
});

test('reviewed legacy shrink preserves a recoverable local copy until explicit removal', async ({
  extensionPage: p
}) => {
  const vaultRouter: VaultRouterConfig = {
    defaultVaultId: 'main',
    vaults: [
      {
        id: 'main',
        name: 'Name',
        vault: 'Notes',
        apiKey: 'protected-marker',
        httpUrl: '',
        httpsUrl: ''
      }
    ],
    rules: Array.from({ length: 100 }, (_, i) => ({
      id: 'r' + i,
      pattern: 'example' + i + '.test',
      type: 'domain',
      priority: i,
      enabled: true,
      vaultId: 'main'
    }))
  };
  const legacy = await legacyRoutingPages(vaultRouter);
  await p.evaluate(
    async ({ pages, vaultRouter }) =>
      chrome.storage.sync.set({ ...pages, options: { vaultRouter, interfaceTheme: 'light' } }),
    legacy
  );
  await p.goto(new URL('/options/index.html', p.url()).href);
  const dialog = p.locator('dialog.routing-review');
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText('protected-marker');
  const choose = async (action: string) => {
    p.once('dialog', (prompt) => {
      void prompt.accept();
    });
    await Promise.all([
      p.waitForEvent('load'),
      dialog.locator('[data-action="' + action + '"]').click()
    ]);
  };
  await expect(dialog.locator('[data-action="trim"]')).toHaveCount(0);
  await dialog.locator('[data-action="select"]').click();
  await expect(dialog.locator('input[data-position]:checked')).toHaveCount(100);
  await expect(dialog.locator('[data-action="apply"]')).toBeDisabled();
  await dialog.locator('[data-action="none"]').click();
  await expect(dialog.locator('[data-action="apply"]')).toBeDisabled();
  await dialog.locator('input[data-position="0"]').check();
  await expect(dialog.locator('[data-action="apply"]')).toBeEnabled();
  await choose('apply');
  await p.locator('[data-nav-panel="maintenance"]').click();
  await p.locator('[data-action-id="maintenance:reviewRouting"]').click();
  await expect(dialog).toContainText('100');
  const read = () =>
    p.evaluate(async () => {
      const key = 'zendio.damagedRoutingSnapshot.v1';
      const { options } = await chrome.storage.sync.get<{
        options: { vaultRouter: VaultRouterConfig };
      }>('options');
      const copy = await chrome.storage.local.get(key);
      return {
        backup: !!copy[key],
        marker: '__zendioVaultRulesV1' in options.vaultRouter,
        credential: options.vaultRouter.vaults[0]?.apiKey === 'protected-marker',
        rules: options.vaultRouter.vaults[0]?.rules?.length ?? 0
      };
    });
  expect(await read()).toEqual({ backup: true, marker: false, credential: true, rules: 1 });
  p.once('dialog', (prompt) => {
    void prompt.accept();
  });
  await dialog.locator('[data-action="delete"]').click();
  await expect.poll(read).toEqual({ backup: false, marker: false, credential: true, rules: 1 });
});

test('a changed local folder keeps a video capture until a deliberate choice', async ({
  context,
  extensionPage
}, testInfo) => {
  const { page, tabId } = await openFixtureWithRuntime(
    context,
    extensionPage,
    'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    youtubeFixtureHtml()
  );
  const sink = await configureSink(extensionPage, 'local', testInfo.outputPath('downloads'));
  try {
    await extensionPage.evaluate(async () => {
      const { deviceLocalVaultBindings: b } = await chrome.storage.local.get<{
        deviceLocalVaultBindings: { bindings: { default: { targetDigest?: string } } };
      }>('deviceLocalVaultBindings');
      delete b.bindings.default.targetDigest;
      await chrome.storage.local.set({ deviceLocalVaultBindings: b });
    });
    await page.reload();
    await injectContentRuntime(extensionPage, tabId);
    await installPlaybackFixture(extensionPage, tabId, true);
    await startVideoMode(extensionPage, tabId);
    await expandVideoPanel(page);
    await page.locator('[data-role="add-btn"]').click();
    await expect(page.locator('.export-destination-label')).toContainText('previous folder');
    await page.locator('[data-role="finish-btn"]').click();
    await expect(page.locator('[data-role="capture-item"]')).toHaveCount(1);
    expect(sink.writeAttempts).toBe(0);
    expect(await sink.list('Video')).toEqual([]);
    expect(
      await extensionPage.evaluate(async () => (await chrome.downloads.search({})).length)
    ).toBe(0);
  } finally {
    await sink.close();
  }
});

test('settings compare and remove only the reviewed conflict copy after a second sync', async ({
  extensionPage: p
}) => {
  const key = 'zendio.conflictingRoutingSnapshot.v1';
  const seed = async (second: boolean) =>
    p.evaluate(
      async ({ key, second }) => {
        const backup = (theme: string) => ({
          incoming: {
            options: {
              interfaceTheme: theme,
              vaultRouter: {
                defaultVaultId: 'main',
                vaults: [
                  {
                    name: 'private-name',
                    id: 'main',
                    vault: 'private-name',
                    apiKey: 'private-marker',
                    httpsUrl: '',
                    httpUrl: ''
                  }
                ]
              }
            }
          }
        });
        if (!second) await chrome.storage.sync.set({ options: { interfaceTheme: 'light' } });
        await chrome.storage.local.set({
          [key]: second ? { ...backup('system'), olderCopies: [backup('dark')] } : backup('dark')
        });
      },
      { key, second }
    );
  const read = () =>
    p.evaluate(async (key) => {
      const { options } = await chrome.storage.sync.get<{
        options: { interfaceTheme: string; vaultRouter?: VaultRouterConfig };
      }>('options');
      const info =
        await chrome.storage.local.get<
          Record<
            string,
            { incoming: { options: { interfaceTheme: string } }; olderCopies?: object[] }
          >
        >(key);
      return {
        theme: options.interfaceTheme,
        restored: options.vaultRouter?.vaults[0]?.apiKey === 'private-marker',
        latest: info[key]?.incoming.options.interfaceTheme,
        count: info[key]?.olderCopies?.length ?? 0
      };
    }, key);
  await seed(false);
  await p.goto(new URL('/options/index.html', p.url()).href);
  const dialog = p.locator('dialog.routing-review');
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText('private-marker');
  await expect(dialog).not.toContainText('private-name');
  await expect(dialog.locator('[data-action="delete"]')).toHaveCount(0);
  await seed(true);
  const click = async (action: string, index: number) => {
    p.once('dialog', (prompt) => {
      void prompt.accept();
    });
    await dialog
      .locator(
        '[data-copy="' + key + '"][data-action="' + action + '"][data-index="' + index + '"]'
      )
      .click();
  };
  await click('restore', 0);
  await expect(dialog.locator('[role="alert"]')).toBeVisible();
  expect(await read()).toEqual({ theme: 'light', restored: false, latest: 'system', count: 1 });
  await p.reload();
  await Promise.all([p.waitForEvent('load'), click('restore', 1)]);
  expect(await read()).toEqual({ theme: 'dark', restored: true, latest: 'system', count: 1 });
  await p.locator('[data-nav-panel="maintenance"]').click();
  await p.locator('[data-action-id="maintenance:reviewRouting"]').click();
  await click('delete', 1);
  await expect.poll(read).toEqual({ theme: 'dark', restored: true, latest: 'system', count: 0 });
});

test('restore a selected backup rule from an empty router and send only to its original vault', async ({
  context,
  extensionPage: p
}, testInfo) => {
  const url = 'https://example.test/docs/review';
  const { tabId } = await openFixtureWithRuntime(
    context,
    p,
    url,
    '<html><title>Route</title><article><p>' +
      'Recovered routing text. '.repeat(90) +
      '</p></article></html>'
  );
  const get = () =>
    p.evaluate(
      async () =>
        (
          await chrome.storage.sync.get<{
            options: StoredOptionsFixture & { vaultRouter: VaultRouterConfig };
          }>('options')
        ).options
    );
  const a = await configureSink(p, 'rest', testInfo.outputPath('downloads'));
  try {
    const options = await get();
    const b = await configureSink(p, 'rest', testInfo.outputPath('downloads'));
    try {
      const row = (await get()).vaultRouter.vaults[0];
      if (!row) throw Error('Missing destination');
      const vaultRouter = {
        ...options.vaultRouter,
        vaults: [
          ...options.vaultRouter.vaults,
          { ...row, id: 'b', name: 'Team B', vault: 'Team B', isDefault: false }
        ],
        rules: []
      };
      const legacy = await legacyRoutingPages({
        ...vaultRouter,
        rules: Array.from({ length: 100 }, (_, priority) => ({
          id: 'r' + priority,
          priority,
          enabled: true,
          type: 'domain',
          pattern: priority === 57 ? 'example.test' : 'other' + priority + '.test',
          vaultId: 'b'
        }))
      });
      await p.evaluate(
        async ({ options, legacy }) => {
          await chrome.storage.sync.set({ options });
          await chrome.storage.local.set({
            'zendio.damagedRoutingSnapshot.v1': {
              options: { ...options, vaultRouter: legacy.vaultRouter },
              ...legacy.pages
            }
          });
        },
        { options: { ...options, vaultRouter }, legacy }
      );
      await p.goto(new URL('/options/index.html', p.url()).href);
      const dialog = p.locator('dialog.routing-review');
      await dialog.locator('[data-action="select"]').click();
      await expect(dialog).not.toContainText('example.test');
      await dialog.locator('label > input:not([data-position])').check();
      await expect(dialog).toContainText('example.test');
      await dialog.locator('[data-action="none"]').click();
      await dialog.locator('[data-position="57"]').check();
      let confirmation = '';
      p.once('dialog', (message) => {
        confirmation = message.message();
        void message.accept();
      });
      await Promise.all([p.waitForEvent('load'), dialog.locator('[data-action="apply"]').click()]);
      expect(confirmation).toContain('Default vault A');
      expect(confirmation).not.toContain('fixture-key');
      expect((await get()).vaultRouter.vaults[1]?.rules).toMatchObject([
        { id: 'r57', vaultId: 'b', pattern: 'example.test', priority: 57 }
      ]);
      await p.evaluate((id) => chrome.tabs.sendMessage(id, { action: 'clipFull' }), tabId);
      await expect.poll(() => [...b.files.values()][0]).toContain('Recovered routing text.');
      expect(a.writeAttempts).toBe(0);
      expect(b.writeAttempts).toBe(1);
    } finally {
      await b.close();
    }
  } finally {
    await a.close();
  }
});

test('equal distributions show swapped destinations, order and a non-destructive keep choice', async ({
  extensionPage: p
}) => {
  const key = 'zendio.conflictingRoutingSnapshot.v1';
  await p.evaluate(async (key) => {
    const vaults = ['a', 'b'].map((id) => ({
      id,
      name: 'hidden-' + id,
      vault: 'private-' + id,
      httpUrl: 'http://user:PASS@localhost',
      httpsUrl: '',
      apiKey: 'PRIVATE_KEY',
      localFolderId: 'private-handle'
    }));
    function configuration(swap: boolean, reverse: boolean) {
      const rules = vaults.map(({ id }, index) => ({
        id,
        type: 'domain',
        priority: 1,
        enabled: true,
        pattern: index ? 'PRIVATE_KEY' : 'example.test',
        vaultId: swap ? (index ? 'a' : 'b') : id
      }));
      return {
        vaultRouter: { vaults, defaultVaultId: 'a', rules: reverse ? rules.reverse() : rules }
      };
    }
    await chrome.storage.sync.set({ options: configuration(false, false) });
    await chrome.storage.local.set({
      [key]: {
        incoming: { options: configuration(true, false) },
        olderCopies: [{ incoming: { options: configuration(false, true) } }]
      }
    });
  }, key);
  await p.goto(new URL('/options/index.html', p.url()).href);
  const dialog = p.locator('dialog.routing-review');
  const swapped = dialog.locator('section').nth(1);
  await expect(swapped).toContainText('A → B');
  await expect(swapped).toContainText('B → A');
  await expect(dialog.locator('section').nth(2)).toContainText('#2 → #1');
  await expect(dialog).not.toContainText(/example\.test|hidden-|PRIVATE_KEY|PASS|private-handle/);
  await swapped.locator('summary').click();
  await expect(swapped).toContainText('example.test');
  await expect(swapped).not.toContainText(/PRIVATE_KEY|PASS|private-handle/);
  p.once('dialog', (prompt) => {
    void prompt.accept();
  });
  await dialog.locator('[data-action="retain"]').click();
  await expect(dialog).toHaveCount(0);
  await p.reload();
  await p.locator('[data-nav-panel="maintenance"]').click();
  await p.locator('[data-action-id="maintenance:reviewRouting"]').click();
  await expect(dialog.locator('[data-action="delete"]')).toHaveCount(2);
  await expect(dialog.locator('section').nth(1)).toContainText('A → B');
});
