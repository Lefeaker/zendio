import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import type { ClipPayload, ClipResultResponse, ClipResultMessage } from '../../src/shared/types';
import { readClipSaveResult } from '../../src/shared/types/clipResult';
import { configureSink, patchSinkOptions, test as exportTest } from './utils/exportTitleSinks';
import { longArticle, openControlledPage } from './performance/workloadEvidence';
import {
  createOptionsFixture,
  findCurrentTabId,
  seedOptions,
  EXTENSION_PATH,
  type StoredOptionsFixture
} from './utils/videoListenerScopeHarness';

// Output assertions need an extension origin, not a development-only harness page.
const test = exportTest.extend({
  extensionPage: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const extensionId = worker.url().split('/')[2];
    if (!extensionId) throw new Error('Missing installed extension identity');
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options/index.html`);
    try {
      await use(page);
    } finally {
      await page.close();
    }
  }
});

const imageData =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=';
const title = 'Review#1 % 中文 (notes)';
const imageName = '图 #% (a).png';

function payload(secondByteLength = Buffer.from(imageData, 'base64').length): ClipPayload {
  return {
    title,
    type: 'video',
    markdown: '![first](aiob-attachment:a)\n![second](aiob-attachment:a)b)',
    meta: {
      url: 'https://attachment-integrity.test/video',
      exportDestination: { kind: 'downloads' },
      attachments: [
        {
          id: 'a',
          fileName: imageName,
          mimeType: 'image/png',
          content: {
            encoding: 'base64',
            data: imageData,
            byteLength: Buffer.from(imageData, 'base64').length
          }
        },
        {
          id: 'a)b',
          fileName: imageName,
          mimeType: 'image/png',
          content: { encoding: 'base64', data: imageData, byteLength: secondByteLength }
        }
      ]
    }
  };
}

test.beforeEach(async ({ extensionPage, context }, testInfo) => {
  const downloads = testInfo.outputPath('downloads');
  await mkdir(downloads, { recursive: true });
  const cdp = await context.newCDPSession(extensionPage);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  await cdp.detach();
  await seedOptions(extensionPage, createOptionsFixture());
  await extensionPage.evaluate(async () => {
    const stored = await chrome.storage.sync.get<{ options: StoredOptionsFixture }>('options');
    await chrome.storage.sync.set({
      options: {
        ...stored.options,
        classifier: { enabled: false },
        templates: { video: '{title}.md' }
      }
    });
  });
});

test(
  'installed download output resolves exact attachment IDs and encoded paths after native uniquification',
  { tag: '@recovery/downloads/unique-path' },
  async ({ extensionPage, context }, testInfo) => {
    const backgroundLogs: string[] = [];
    context.serviceWorkers()[0]?.on('console', (message) => backgroundLogs.push(message.text()));
    const downloads = testInfo.outputPath('downloads');
    // A real existing file forces the browser to choose a different physical leaf name.
    const existing = path.join(
      downloads,
      title.replaceAll('%', '_'),
      imageName.replaceAll('%', '_')
    );
    await mkdir(path.dirname(existing), { recursive: true });
    await writeFile(existing, 'protected existing file');
    const response: ClipResultResponse = await extensionPage.evaluate(
      (clip) => chrome.runtime.sendMessage({ type: 'CLIP_RESULT', payload: clip }),
      payload()
    );
    const diagnosticPath = testInfo.outputPath('clip-result.json');
    await writeFile(
      diagnosticPath,
      JSON.stringify({
        response,
        backgroundLogs,
        downloads: await extensionPage.evaluate(() => chrome.downloads.search({}))
      })
    );
    await testInfo.attach('clip-result', { contentType: 'application/json', path: diagnosticPath });
    expect(response.success).toBe(true);
    if (!response.success) throw new Error('Installed clip failed');
    const files = await extensionPage.evaluate(() => chrome.downloads.search({}));
    expect(files).toHaveLength(3);
    expect(files.every((file) => file.filename.startsWith(`${downloads}${path.sep}`))).toBe(true);
    expect(files.every((file) => file.state === 'complete')).toBe(true);
    expect(await readFile(existing, 'utf8')).toBe('protected existing file');
    const markdown = await readFile(response.filePath, 'utf8');
    expect(markdown).not.toContain('aiob-attachment:');
    const references = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/gu)].map((match) => match[1]);
    expect(references).toHaveLength(2);
    expect(new Set(references).size).toBe(2);
    const resolvedPaths: string[] = [];
    for (const reference of references) {
      const url = new URL(reference, pathToFileURL(response.filePath));
      expect(url.hash).toBe('');
      expect(url.search).toBe('');
      const resolved = fileURLToPath(url);
      expect(files.some((file) => file.filename === resolved)).toBe(true);
      expect(await readFile(resolved)).toEqual(Buffer.from(imageData, 'base64'));
      resolvedPaths.push(resolved);
    }
    const identity = await extensionPage.evaluate(() => ({
      id: chrome.runtime.id,
      version: chrome.runtime.getManifest().version
    }));
    await testInfo.attach('actual-attachment-artifacts', {
      contentType: 'application/json',
      body: JSON.stringify({
        ...identity,
        fixture: 'installed Chromium extension; real native downloads; synthetic clip input',
        manifestSha256: createHash('sha256')
          .update(await readFile(path.join(EXTENSION_PATH, 'manifest.json')))
          .digest('hex'),
        markdown,
        resolvedPaths,
        files: files.map(({ filename, state }) => ({ filename, state }))
      })
    });
  }
);

test('installed message boundary rejects a malformed second attachment before creating any download', async ({
  extensionPage
}) => {
  const response: ClipResultResponse = await extensionPage.evaluate(
    (clip) => chrome.runtime.sendMessage({ type: 'CLIP_RESULT', payload: clip }),
    payload(1)
  );
  expect(response).toMatchObject({
    success: false,
    outcome: 'failed',
    failureCategory: 'validation'
  });
  expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
});

for (const withAttachments of [false, true]) {
  test(`installed export preserves literal attachment examples with attachments=${withAttachments}`, async ({
    extensionPage
  }) => {
    const marker = '![example](aiob-attachment:a)';
    const literal = [
      `# Examples\n\n\`\`\`markdown\n${marker}\n\`\`\`\n\nUse \`${marker}\` here.\n\n    ${marker}\n\n!\\[example](aiob-attachment:a)`,
      `1. Intro\n2. ~~~markdown\n   ${marker}\n   ~~~`,
      `1. Intro\n2. \`\`\`markdown\n   ${marker}\n   \`\`\``,
      `1. Intro\n2. \`\`\`markdown\n   ${marker}\n   \`\`\`\``,
      `1. Intro\n2. \`\`\`markdown\n   ${marker}`,
      `<https://example.com/${marker}>`,
      `[documentation](https://example.com "${marker}")`,
      `[image](https://example.com/${marker})`,
      `[documentation]: https://example.com "${marker}"\n\n[documentation]`
    ].join('\n\n');
    const clip = payload();
    clip.markdown = withAttachments ? `${literal}\n\n${clip.markdown}` : literal;
    if (!withAttachments && clip.meta) delete clip.meta.attachments;
    const response: ClipResultResponse = await extensionPage.evaluate(
      (input) => chrome.runtime.sendMessage({ type: 'CLIP_RESULT', payload: input }),
      clip
    );
    expect(response.success).toBe(true);
    if (!response.success) throw new Error('Literal example export failed');
    const markdown = await readFile(response.filePath, 'utf8');
    expect(markdown).toContain(literal);
    if (withAttachments) {
      expect(markdown).not.toContain('![first](aiob-attachment:');
      expect(markdown).not.toContain('![second](aiob-attachment:');
    }
    const files = await extensionPage.evaluate(() => chrome.downloads.search({}));
    expect(files).toHaveLength(withAttachments ? 3 : 1);
    expect(files.every((file) => file.state === 'complete')).toBe(true);
  });
}

const missingReferenceCases: [string, string][] = [
  [
    'next to a literal example',
    '[documentation](https://example.com "![example](aiob-attachment:missing)")\n\n![real](aiob-attachment:missing)'
  ],
  [
    'inside an invalid link crossing a heading boundary',
    '# [outer](https://example.com "![example](aiob-attachment:missing)"\n)\n'
  ]
];
for (const [name, markdown] of missingReferenceCases) {
  test(`installed export rejects a real missing reference ${name} before writing`, async ({
    extensionPage
  }) => {
    const clip = payload();
    clip.markdown = markdown;
    const response: ClipResultResponse = await extensionPage.evaluate(
      (input) => chrome.runtime.sendMessage({ type: 'CLIP_RESULT', payload: input }),
      clip
    );
    expect(response).toMatchObject({
      success: false,
      outcome: 'failed',
      failureCategory: 'validation'
    });
    expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);
  });
}

const orderedItemDestinations: ('downloads' | 'rest')[] = ['downloads', 'rest'];
for (const destination of orderedItemDestinations) {
  test(`installed ${destination} export cannot hide a live attachment across ordered items`, async ({
    extensionPage
  }, testInfo) => {
    const sink = await configureSink(extensionPage, destination, testInfo.outputPath('downloads'));
    const clip: ClipPayload = {
      title: 'List boundary',
      type: 'article',
      markdown: '1. `literal\n2. ![Screenshot](aiob-attachment:a)\n3. literal`',
      meta: { url: 'https://attachment-integrity.test/list' }
    };
    try {
      const missing: ClipResultResponse = await extensionPage.evaluate(
        (data) => chrome.runtime.sendMessage({ type: 'clip', data }),
        clip
      );
      expect(missing).toMatchObject({ success: false, failureCategory: 'validation' });
      expect(sink.writeAttempts).toBe(0);
      expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(0);

      clip.meta = { ...clip.meta, attachments: payload().meta?.attachments?.slice(0, 1) };
      const saved: ClipResultResponse = await extensionPage.evaluate(
        (data) => chrome.runtime.sendMessage({ type: 'clip', data }),
        clip
      );
      expect(saved.success).toBe(true);
      if (!saved.success) throw new Error('List attachment export failed');
      const markdown =
        destination === 'rest'
          ? await sink.read('Articles/list-boundary.md')
          : await readFile(saved.filePath, 'utf8');
      expect(markdown).not.toContain('aiob-attachment:');
      expect(markdown).toContain('1. `literal');
      expect(markdown).toContain('3. literal`');
      const href = /!\[Screenshot\]\(([^)]+)\)/u.exec(markdown)?.[1];
      expect(href).toBeTruthy();
      if (!href) throw new Error('Missing resolved attachment path');
      if (destination === 'rest') {
        const relativePath = path.posix.join('Articles', decodeURIComponent(href));
        expect(sink.writeAttempts).toBe(2);
        expect(sink.files.get(`/vault/${relativePath}`)).toBe(
          Buffer.from(imageData, 'base64').toString('utf8')
        );
      } else {
        const bytes = await readFile(
          path.resolve(path.dirname(saved.filePath), decodeURIComponent(href))
        );
        expect(bytes).toEqual(Buffer.from(imageData, 'base64'));
        expect(await extensionPage.evaluate(() => chrome.downloads.search({}))).toHaveLength(2);
      }
    } finally {
      await sink.close();
    }
  });
}

test('full article clipping preserves an attachment example in a website link title', async ({
  extensionPage,
  context
}, testInfo) => {
  const marker = '![shot](aiob-attachment:example)';
  const html = longArticle('Literal link title', 20).replace(
    '</article>',
    `<p><a href="https://example.com" title="${marker}">documentation example</a></p></article>`
  );
  const page = await openControlledPage(context, 'https://example.com/literal-link', html);
  const tabId = await findCurrentTabId(extensionPage, page.url());
  await extensionPage.evaluate((id) => chrome.tabs.sendMessage(id, { action: 'clipFull' }), tabId);
  await expect
    .poll(async () => {
      const files = await extensionPage.evaluate(() => chrome.downloads.search({}));
      return files.length === 1 && files[0]?.state === 'complete';
    })
    .toBe(true);
  const files = await extensionPage.evaluate(() => chrome.downloads.search({}));
  const file = files[0];
  if (!file) throw new Error('Missing clipped article file');
  const markdown = await readFile(file.filename, 'utf8');
  expect(markdown).toContain(`[documentation example](https://example.com/ "${marker}")`);
  expect(markdown).toContain('Evidence paragraph 19 measured content.');
  await testInfo.attach('full-article-literal-output', {
    contentType: 'application/json',
    body: JSON.stringify({
      fixture: 'controlled HTML through installed content clipFull and native Downloads',
      filename: file.filename,
      state: file.state,
      markdown
    })
  });
});

const continuationDestinations: ('rest' | 'local')[] = ['rest', 'local'];
for (const destination of continuationDestinations) {
  for (const change of ['intact', 'missing', 'changed']) {
    test(
      `installed ${destination} continuation rechecks ${change} confirmed attachment bytes`,
      { tag: `@recovery/continuation/${destination}/${change}` },
      async ({ extensionPage }, testInfo) => {
        const sink = await configureSink(
          extensionPage,
          destination,
          testInfo.outputPath('downloads')
        );
        try {
          await patchSinkOptions(extensionPage, [
            { path: ['templates', 'video'], value: 'Video/resume.md' },
            {
              path: ['video', 'screenshotAttachment'],
              value: {
                locationTemplate: './assets/resume',
                fileNameTemplate: '${originalAttachmentFileName}',
                markdownUrlFormat: ''
              }
            }
          ]);
          const clip: ClipPayload = {
            title: 'Resume',
            type: 'video',
            markdown: '![A](aiob-attachment:a)\n![B](aiob-attachment:b)',
            meta: {
              operationId: 'op_readback1',
              exportStartedAt: Date.now(),
              exportDestination: { kind: 'vault', vaultId: 'default' },
              attachments: ['a', 'b'].map((id) => ({
                id,
                fileName: `${id}.jpg`,
                mimeType: 'image/png',
                content: {
                  encoding: 'base64',
                  data: imageData,
                  byteLength: Buffer.from(imageData, 'base64').length
                }
              }))
            }
          };
          const firstPath = 'Video/assets/resume/a.jpg';
          const secondPath = 'Video/assets/resume/b.jpg';
          if (destination === 'rest') sink.setWriteFailureAt(2);
          else await sink.changeFile(secondPath, 'directory');
          const send = async () =>
            readClipSaveResult(
              await extensionPage.evaluate<ClipResultResponse, ClipPayload>(
                (input) =>
                  chrome.runtime.sendMessage<ClipResultMessage, ClipResultResponse>({
                    type: 'CLIP_RESULT',
                    payload: input
                  }),
                clip
              )
            );
          const first = await send();
          expect(first).toMatchObject({
            success: false,
            outcome: 'unknown',
            attachmentProgress: { confirmed: [{ id: 'a', outputPath: firstPath }] }
          });
          if (first.success || !first.attachmentProgress || !clip.meta)
            throw new Error('Missing partial-save confirmation');
          expect(first.attachmentProgress.confirmed).toHaveLength(1);
          const bytes = [...Buffer.from(imageData, 'base64')];
          expect(await sink.readBytes(firstPath)).toEqual(bytes);
          expect(sink.readAttempts).toBe(0);
          if (destination === 'rest') sink.setWriteFailureAt();
          else await sink.changeFile(secondPath, null);
          const changedBytes = [...bytes];
          changedBytes[changedBytes.length - 1] = 0;
          if (change !== 'intact')
            await sink.changeFile(firstPath, change === 'missing' ? null : changedBytes);
          const writesBefore = sink.writeAttempts;
          clip.meta.attachmentProgress = first.attachmentProgress;
          const resumed = await send();
          if (change === 'intact') {
            expect(resumed.success).toBe(true);
            expect(await sink.readBytes(firstPath)).toEqual(bytes);
            expect(await sink.readBytes(secondPath)).toEqual(bytes);
            expect(await sink.read('Video/resume.md')).toContain('![A](assets/resume/a.jpg)');
            if (destination === 'rest') expect(sink.writeAttempts - writesBefore).toBe(2);
          } else {
            expect(resumed).toMatchObject({
              success: false,
              outcome: 'unknown',
              attachmentProgress: { blocked: true, confirmed: first.attachmentProgress.confirmed }
            });
            expect(await sink.readBytes(firstPath)).toEqual(
              change === 'missing' ? null : changedBytes
            );
            expect(await sink.readBytes(secondPath)).toBeNull();
            expect(await sink.readBytes('Video/resume.md')).toBeNull();
            expect(sink.writeAttempts).toBe(writesBefore);
          }
          if (destination === 'rest') expect(sink.readAttempts).toBe(1);
        } finally {
          await sink.close();
        }
      }
    );
  }
}

test('native local save stops remaining files when its first write exceeds the deadline', async ({
  extensionPage,
  context
}, testInfo) => {
  const sink = await configureSink(extensionPage, 'local', testInfo.outputPath('downloads'));
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error('Missing extension background');
  await patchSinkOptions(extensionPage, [
    { path: ['templates', 'video'], value: 'Video/deadline.md' },
    {
      path: ['video', 'screenshotAttachment'],
      value: {
        locationTemplate: './assets/deadline',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: ''
      }
    }
  ]);
  const probe = await worker.evaluateHandle(() => {
    const writeDescriptor:
      | TypedPropertyDescriptor<FileSystemWritableFileStream['write']>
      | undefined = Object.getOwnPropertyDescriptor(
      FileSystemWritableFileStream.prototype,
      'write'
    );
    const ownClose = Object.getOwnPropertyDescriptor(
      FileSystemWritableFileStream.prototype,
      'close'
    );
    const closeDescriptor:
      | TypedPropertyDescriptor<FileSystemWritableFileStream['close']>
      | undefined = ownClose ?? Object.getOwnPropertyDescriptor(WritableStream.prototype, 'close');
    const ownAbort = Object.getOwnPropertyDescriptor(
      FileSystemWritableFileStream.prototype,
      'abort'
    );
    const abortDescriptor:
      | TypedPropertyDescriptor<FileSystemWritableFileStream['abort']>
      | undefined = ownAbort ?? Object.getOwnPropertyDescriptor(WritableStream.prototype, 'abort');
    const write = writeDescriptor?.value,
      close = closeDescriptor?.value,
      abort = abortDescriptor?.value;
    if (!writeDescriptor || !closeDescriptor || !abortDescriptor || !write || !close || !abort)
      throw new Error('Missing native stream methods');
    const set = globalThis.setTimeout.bind(globalThis),
      clear = globalThis.clearTimeout.bind(globalThis);
    const deadlines = new Map<ReturnType<typeof setTimeout>, () => void>();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = { writes: 0, closes: 0, aborts: 0 };
    Object.defineProperty(globalThis, 'setTimeout', {
      configurable: true,
      value: (...args: Parameters<typeof setTimeout>) => {
        const id = set(...args);
        if (
          typeof args[0] === 'function' &&
          typeof args[1] === 'number' &&
          args[1] > 110_000 &&
          args[1] <= 120_000
        )
          deadlines.set(id, () => args[0]());
        return id;
      }
    });
    Object.defineProperty(globalThis, 'clearTimeout', {
      configurable: true,
      value: (id: ReturnType<typeof setTimeout>) => {
        deadlines.delete(id);
        clear(id);
      }
    });
    Object.defineProperty(FileSystemWritableFileStream.prototype, 'write', {
      ...writeDescriptor,
      value: function (
        this: FileSystemWritableFileStream,
        ...args: Parameters<FileSystemWritableFileStream['write']>
      ) {
        state.writes++;
        return state.writes === 1
          ? gate.then(() => write.apply(this, args))
          : write.apply(this, args);
      }
    });
    Object.defineProperty(FileSystemWritableFileStream.prototype, 'close', {
      ...closeDescriptor,
      value: function (this: FileSystemWritableFileStream) {
        state.closes++;
        return close.call(this);
      }
    });
    Object.defineProperty(FileSystemWritableFileStream.prototype, 'abort', {
      ...abortDescriptor,
      value: function (this: FileSystemWritableFileStream) {
        state.aborts++;
        return abort.call(this);
      }
    });
    return {
      state,
      release,
      expire() {
        if (!deadlines.size) throw new Error('Missing active deadline');
        for (const fire of [...deadlines.values()]) fire();
      },
      restore() {
        Object.defineProperty(globalThis, 'setTimeout', { configurable: true, value: set });
        Object.defineProperty(globalThis, 'clearTimeout', { configurable: true, value: clear });
        Object.defineProperty(FileSystemWritableFileStream.prototype, 'write', writeDescriptor);
        if (ownClose)
          Object.defineProperty(FileSystemWritableFileStream.prototype, 'close', ownClose);
        else Reflect.deleteProperty(FileSystemWritableFileStream.prototype, 'close');
        if (ownAbort)
          Object.defineProperty(FileSystemWritableFileStream.prototype, 'abort', ownAbort);
        else Reflect.deleteProperty(FileSystemWritableFileStream.prototype, 'abort');
      }
    };
  });
  try {
    const clip: ClipPayload = {
      title: 'Deadline',
      type: 'video',
      markdown: '![A](aiob-attachment:a)\n![B](aiob-attachment:b)',
      meta: {
        operationId: 'op_localdeadline',
        exportDestination: { kind: 'vault', vaultId: 'default' },
        attachments: ['a', 'b'].map((id) => ({
          id,
          fileName: `${id}.jpg`,
          mimeType: 'image/jpeg',
          content: { encoding: 'base64', data: 'YWFh', byteLength: 3 }
        }))
      }
    };
    const pending = extensionPage.evaluate<ClipResultResponse, ClipPayload>(
      (input) =>
        chrome.runtime.sendMessage<ClipResultMessage, ClipResultResponse>({
          type: 'CLIP_RESULT',
          payload: input
        }),
      clip
    );
    await expect.poll(() => probe.evaluate((value) => value.state.writes)).toBe(1);
    await probe.evaluate((value) => value.expire());
    expect(await pending).toMatchObject({
      success: false,
      outcome: 'unknown',
      failureCategory: 'timeout',
      attachmentProgress: { confirmed: [] }
    });
    await expect.poll(() => probe.evaluate((value) => value.state.aborts)).toBe(1);
    await probe.evaluate((value) => value.release());
    await expect
      .poll(() => probe.evaluate((value) => value.state))
      .toEqual({ writes: 1, closes: 0, aborts: 1 });
    expect(await sink.readBytes('Video/assets/deadline/b.jpg')).toBeNull();
    expect(await sink.readBytes('Video/deadline.md')).toBeNull();
    expect((await sink.readBytes('Video/assets/deadline/a.jpg')) ?? []).toEqual([]);
  } finally {
    await probe.evaluate((value) => {
      value.release();
      value.restore();
    });
    await probe.dispose();
    await sink.close();
  }
});

test('installed offscreen writer rejects early cancellation and expired writes without replacing native bytes', async ({
  extensionPage,
  context
}, testInfo) => {
  const sink = await configureSink(extensionPage, 'local', testInfo.outputPath('downloads'));
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error('Missing extension background');
  try {
    await worker.evaluate(async () => {
      await chrome.offscreen.createDocument({
        url: 'offscreen/local-vault.html',
        reasons: [chrome.offscreen.Reason.LOCAL_STORAGE],
        justification: 'Verify the installed local writer in an isolated test profile.'
      });
    });
    await sink.changeFile('protected.md', [111, 108, 100]);
    const result = await worker.evaluate(async () => {
      const control = { requestId: crypto.randomUUID(), deadlineAt: Date.now() + 60_000 };
      const request = {
        type: 'AIIOB_LOCAL_VAULT_WRITE',
        folderId: 'title-test-folder',
        filePath: 'protected.md',
        contentType: 'text/markdown',
        content: { kind: 'text', text: 'replacement' }
      };
      const cancelled = await chrome.runtime.sendMessage<object, { ok: boolean }>({
        type: 'AIIOB_LOCAL_VAULT_CANCEL_WRITE',
        ...control
      });
      const early = await chrome.runtime.sendMessage<object, { ok: boolean; interrupted?: string }>(
        { ...request, control }
      );
      const expired = await chrome.runtime.sendMessage<
        object,
        { ok: boolean; interrupted?: string }
      >({ ...request, control: { requestId: crypto.randomUUID(), deadlineAt: Date.now() - 1 } });
      const valid = await chrome.runtime.sendMessage<object, { ok: boolean }>({
        ...request,
        filePath: 'accepted.md',
        control: { requestId: crypto.randomUUID(), deadlineAt: Date.now() + 60_000 }
      });
      return { cancelled, early, expired, valid };
    });
    expect(result).toMatchObject({
      cancelled: { ok: true },
      early: { ok: false, interrupted: 'cancelled' },
      expired: { ok: false, interrupted: 'timeout' },
      valid: { ok: true }
    });
    expect(await sink.read('protected.md')).toBe('old');
    expect(await sink.read('accepted.md')).toBe('replacement');
  } finally {
    await sink.close();
  }
});
