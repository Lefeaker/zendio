import { expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { EXTENSION_PATH } from './utils/extensionContext';
import { testWithExtension as test } from './utils/extensionFixture';
import type {
  VideoScreenshotCacheMessage,
  VideoScreenshotCacheResponse
} from '../../src/shared/videoScreenshotCache/messages';
import type { SerializedClipAttachmentBinaryContent } from '../../src/shared/attachments/clipAttachmentBinary';
import type { VideoScreenshotCacheRef } from '../../src/shared/videoScreenshotCache/types';

interface CacheQueryCounts {
  opens: number;
  fullScans: number;
  fullRows: number;
  pageReads: number;
}

test('native screenshot saves avoid unrelated Blob scans and retain their exact bytes', async ({
  context,
  extensionPage
}, testInfo) => {
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error('Missing extension worker');
  const binary = await extensionPage.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Missing canvas');
    const pixels = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i++)
      pixels.data[i] = i % 4 === 3 ? 255 : (i * 31 + (i >> 8)) % 256;
    ctx.putImageData(pixels, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error('JPEG unavailable'))),
        'image/jpeg',
        0.8
      )
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (const value of bytes) text += String.fromCharCode(value);
    const binary: SerializedClipAttachmentBinaryContent = {
      encoding: 'base64',
      data: btoa(text),
      byteLength: bytes.length
    };
    return binary;
  });
  const send = (message: VideoScreenshotCacheMessage) =>
    extensionPage.evaluate(
      (request) =>
        chrome.runtime.sendMessage<VideoScreenshotCacheMessage, VideoScreenshotCacheResponse>(
          request
        ),
      message
    );
  const save = async (pageKey: string, index: number): Promise<VideoScreenshotCacheRef> => {
    const response = await send({
      type: 'AIIOB_VIDEO_SCREENSHOT_CACHE',
      operation: 'save',
      input: {
        pageKey,
        captureId: `capture-${index}`,
        screenshot: {
          id: `${pageKey}-${index}`,
          fileName: `capture-${index}.jpg`,
          mimeType: 'image/jpeg',
          capturedAt: Date.now(),
          content: binary
        }
      }
    });
    if (!response.success || response.operation !== 'save' || response.result.status !== 'saved')
      throw new Error('Native cache save failed');
    return response.result.ref;
  };
  const unrelated: VideoScreenshotCacheRef[] = [];
  for (let i = 0; i < 40; i++) unrelated.push(await save('unrelated-page', i));
  const probe = await worker.evaluateHandle(() => {
    const counts: CacheQueryCounts = { opens: 0, fullScans: 0, fullRows: 0, pageReads: 0 };
    const factoryDescriptor = Object.getOwnPropertyDescriptors(IDBFactory.prototype).open;
    const storeDescriptor = Object.getOwnPropertyDescriptors(IDBObjectStore.prototype).getAll;
    const indexDescriptor = Object.getOwnPropertyDescriptors(IDBIndex.prototype).getAll;
    const open = factoryDescriptor.value;
    const getAll = storeDescriptor.value;
    const indexGetAll = indexDescriptor.value;
    if (!open || !getAll || !indexGetAll) throw new Error('Native IDB methods unavailable');
    const cache = (store: IDBObjectStore) =>
      store.transaction.db.name === 'aiob-video-screenshot-cache' && store.name === 'entries';
    IDBFactory.prototype.open = function (name, version) {
      if (name === 'aiob-video-screenshot-cache') counts.opens++;
      return open.call(this, name, version);
    };
    IDBObjectStore.prototype.getAll = function (query, count) {
      const request = getAll.call(this, query, count);
      if (cache(this)) {
        counts.fullScans++;
        request.addEventListener('success', () => {
          counts.fullRows += request.result.length;
        });
      }
      return request;
    };
    IDBIndex.prototype.getAll = function (query, count) {
      if (cache(this.objectStore) && this.name === 'byPageKey') counts.pageReads++;
      return indexGetAll.call(this, query, count);
    };
    return {
      counts,
      restore() {
        Object.defineProperty(IDBFactory.prototype, 'open', factoryDescriptor);
        Object.defineProperty(IDBObjectStore.prototype, 'getAll', storeDescriptor);
        Object.defineProperty(IDBIndex.prototype, 'getAll', indexDescriptor);
      }
    };
  });
  const saved: VideoScreenshotCacheRef[] = [];
  const samples: number[] = [];
  let counts: CacheQueryCounts;
  try {
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      saved.push(await save('measured-page', i));
      samples.push(performance.now() - start);
    }
    counts = await probe.evaluate((value) => value.counts);
  } finally {
    await probe.evaluate((value) => value.restore());
    await probe.dispose();
  }
  for (const ref of [...unrelated, ...saved]) {
    const response = await send({ type: 'AIIOB_VIDEO_SCREENSHOT_CACHE', operation: 'load', ref });
    if (!response.success || response.operation !== 'load' || response.status !== 'loaded')
      throw new Error('Cached bytes missing');
    expect(response.screenshot.content).toEqual(binary);
  }
  const metrics = {
    counts,
    samples,
    jpegBytes: binary.byteLength,
    seeded: unrelated.length,
    saved: saved.length,
    browser: context.browser()?.version(),
    node: process.version,
    backgroundSha256: createHash('sha256')
      .update(await fs.readFile(path.join(EXTENSION_PATH, 'background/index.js')))
      .digest('hex')
  };
  const output = testInfo.outputPath('cache-query-samples.json');
  await fs.writeFile(output, JSON.stringify(metrics, null, 2));
  await testInfo.attach('cache-query-samples', { path: output, contentType: 'application/json' });
  expect(counts.fullScans).toBe(0);
  expect(counts.pageReads).toBe(0);
  expect(counts.opens).toBe(saved.length);
});
