import { openOptionsNavigation } from './utils/optionsNavigation';
import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Page,
  type TestInfo
} from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ClipPayload, ClipResultMessage, ClipResultResponse } from '../../src/shared/types';
import { configureSink, patchSinkOptions } from '../e2e/utils/exportTitleSinks';

const folder = 'DesktopAudit';
const extension = path.resolve(process.env.PLAYWRIGHT_DIST_DIR ?? 'build/dist');

async function settings(context: BrowserContext) {
  const match = (w: { url(): string }) => w.url().endsWith('/background/index.js');
  const worker =
    context.serviceWorkers().find(match) ?? (await context.waitForEvent('serviceworker', match));
  const page = await context.newPage();
  await page.goto(new URL('/options/index.html', worker.url()).href);
  await openOptionsNavigation(page);
  await page.locator('[data-nav-panel="storage"]').click();
  return page;
}

async function readLocal(page: Page, relativePath: string) {
  return page.evaluate(
    async ({ root, relative }) => {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(root);
      const parts = relative.split('/');
      const file = parts.pop();
      if (!file) throw new Error('Expected a file');
      for (const part of parts) dir = await dir.getDirectoryHandle(part);
      return [
        ...new Uint8Array(await (await (await dir.getFileHandle(file)).getFile()).arrayBuffer())
      ];
    },
    { root: folder, relative: relativePath }
  );
}

test('desktop vault local capability and supported writes after restart', async ({
  browserName
}, info) => {
  test.skip(browserName !== 'chromium', 'Installed Chromium extension test');
  await verifyVault('local', info);
});
test('desktop vault REST writes after restart', async ({ browserName }, info) => {
  test.skip(browserName !== 'chromium', 'Installed Chromium extension test');
  await verifyVault('rest', info);
});
async function verifyVault(route: 'local' | 'rest', info: TestInfo) {
  const profile = await mkdtemp(path.join(tmpdir(), 'zendio-desktop-'));
  const { executablePath, args = [] } = info.project.use.launchOptions ?? {};
  const launch = () =>
    chromium.launchPersistentContext(profile, {
      ...(executablePath ? { executablePath } : {}),
      headless: false,
      args: [
        ...args,
        '--headless=new',
        '--disable-extensions-except=' + extension,
        '--load-extension=' + extension
      ]
    });
  let context: BrowserContext | undefined;
  let sink: Awaited<ReturnType<typeof configureSink>> | undefined;
  try {
    context = await launch();
    const page = await settings(context);
    if (route === 'local') {
      const picker = await page.evaluate(
        () => typeof Reflect.get(window, 'showDirectoryPicker') === 'function'
      );
      // Pin the observed defaults rather than accepting a silent capability regression.
      expect(picker).toBe(info.project.name !== 'brave');
      if (!picker) {
        await expect(page.locator('.local-folder-trigger')).toHaveCount(0);
        await expect(
          page.locator('[data-panel-id="storage"] .option-support-note a').first()
        ).toHaveAttribute('href', /obsidian-local-rest-api/);
        info.annotations.push({
          type: 'capability',
          description: 'No native picker. Verified REST guidance.'
        });
        return;
      }
    }
    sink = await configureSink(
      page,
      route === 'rest' ? 'rest' : 'downloads',
      info.outputPath('downloads')
    );
    await patchSinkOptions(page, [
      { path: ['templates', 'video'], value: 'Video/audit.md' },
      {
        path: ['video', 'screenshotAttachment'],
        value: {
          locationTemplate: './assets',
          fileNameTemplate: '${originalAttachmentFileName}',
          markdownUrlFormat: ''
        }
      }
    ]);
    if (route === 'local') {
      // Only the OS picker is substituted. Use a native, persistent OPFS handle.
      await page.reload();
      await openOptionsNavigation(page);
      await page.locator('[data-nav-panel="storage"]').click();
      await page.evaluate((name) => {
        Object.defineProperty(window, 'showDirectoryPicker', {
          value: async () =>
            (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true })
        });
      }, folder);
      const trigger = page.locator('.local-folder-trigger').first();
      await trigger.click();
      await expect(trigger).toContainText(folder);
    }
    await context.close();
    context = await launch();
    const resumed = await settings(context);
    if (route === 'local')
      await expect(resumed.locator('.local-folder-trigger').first()).toContainText(folder);
    const jpeg = await resumed.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      return canvas.toDataURL('image/jpeg').slice('data:image/jpeg;base64,'.length);
    });
    expect(Buffer.from(jpeg, 'base64').subarray(0, 2)).toEqual(Buffer.from([255, 216]));
    const clip: ClipPayload = {
      type: 'video',
      title: 'Desktop audit',
      markdown: '![proof](aiob-attachment:a)',
      meta: {
        exportDestination: { kind: 'vault', vaultId: 'default' },
        attachments: [
          {
            id: 'a',
            fileName: 'proof.jpg',
            mimeType: 'image/jpeg',
            content: {
              encoding: 'base64',
              data: jpeg,
              byteLength: Buffer.from(jpeg, 'base64').length
            }
          }
        ]
      }
    };
    const result = await resumed.evaluate<ClipResultResponse, ClipPayload>(
      (payload) =>
        chrome.runtime.sendMessage<ClipResultMessage, ClipResultResponse>({
          type: 'CLIP_RESULT',
          payload
        }),
      clip
    );
    expect(result).toMatchObject({ success: true });
    const note =
      route === 'rest'
        ? await sink.read('Video/audit.md')
        : Buffer.from(await readLocal(resumed, 'Video/audit.md')).toString();
    expect(note).toContain('![proof](assets/proof.jpg)');
    const image =
      route === 'rest'
        ? await sink.readBytes('Video/assets/proof.jpg')
        : await readLocal(resumed, 'Video/assets/proof.jpg');
    expect(image).toEqual([...Buffer.from(jpeg, 'base64')]);
    expect(sink.writeAttempts).toBe(route === 'rest' ? 2 : 0);
    expect(await resumed.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
  } finally {
    try {
      await context?.close();
    } finally {
      try {
        await sink?.close();
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    }
  }
}
