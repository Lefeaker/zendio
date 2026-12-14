import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium, expect, type Page } from '@playwright/test';
import type { StoredOptions } from '../../../src/shared/types/options';
import {
  createOptionsMutationRequest,
  type OptionsPatch,
  type OptionsMutationRequest,
  type OptionsMutationResponse
} from '../../../src/shared/types/optionsMutationMessages';
import { testWithExtension, EXTENSION_PATH } from './videoListenerScopeHarness';

// Native download preferences preserve chrome.downloads' supplied filename.
// CDP's `allow` override replaces it with the data URL's generic download.md.
export const test = testWithExtension.extend({
  context: async ({ browserName }, use, testInfo) => {
    void browserName;
    const profile = testInfo.outputPath('profile');
    const downloads = testInfo.outputPath('downloads');
    await fs.mkdir(path.join(profile, 'Default'), { recursive: true });
    await fs.mkdir(downloads, { recursive: true });
    await fs.writeFile(
      path.join(profile, 'Default', 'Preferences'),
      JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } })
    );
    const context = await chromium.launchPersistentContext(profile, {
      headless: true,
      channel: 'chromium',
      acceptDownloads: false,
      args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`]
    });
    try {
      await context.tracing.start({ screenshots: true, snapshots: true });
      await use(context);
    } finally {
      await context.tracing.stop({
        path:
          testInfo.status !== testInfo.expectedStatus ? testInfo.outputPath('trace.zip') : undefined
      });
      await context.close();
      await fs.rm(profile, { recursive: true, force: true });
    }
  }
});

export type Destination = 'downloads' | 'local' | 'rest' | 'explicit-downloads';
const folderId = 'title-test-folder';

export async function patchSinkOptions(page: Page, patches: OptionsPatch[]): Promise<void> {
  const response = await page.evaluate<
    OptionsMutationResponse,
    ReturnType<typeof createOptionsMutationRequest>
  >(
    (request) =>
      chrome.runtime.sendMessage<OptionsMutationRequest, OptionsMutationResponse>(request),
    createOptionsMutationRequest(`sink-patch-${crypto.randomUUID()}`, { kind: 'patch', patches })
  );
  expect(response.success).toBe(true);
}
export async function configureSink(page: Page, destination: Destination, outputDirectory: string) {
  const received = new Map<string, Buffer>();
  let writeStatus = 200;
  let holdReply = false;
  let writeAttempts = 0;
  let failWriteAt: number | undefined;
  let readAttempts = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const key = decodeURIComponent(request.url ?? '');
      if (request.method === 'GET' && key.startsWith('/vault/')) {
        readAttempts += 1;
        const content = received.get(key);
        response.writeHead(content ? 200 : 404, { 'Content-Type': 'application/octet-stream' });
        response.end(content);
        return;
      }
      let status = 200;
      if (request.method === 'PUT') {
        writeAttempts += 1;
        status = writeAttempts === failWriteAt ? 500 : writeStatus;
        if (status < 400) received.set(key, Buffer.concat(chunks));
        if (holdReply) return;
      }
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test REST address');
  const endpoint = `http://127.0.0.1:${address.port}`;
  if (destination === 'local') {
    await page.evaluate(async (id) => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getDirectoryHandle(id, { create: true });
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ai2ob-local-vault-folders', 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore('folders', { keyPath: 'id' });
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction('folders', 'readwrite');
          transaction.objectStore('folders').put({ id, name: 'Title Test', handle });
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          transaction.onabort = () => reject(transaction.error);
        };
      });
    }, folderId);
  }
  await page.evaluate(
    async ({ endpoint, destination, folderId }) => {
      const stored = await chrome.storage.sync.get<{ options: StoredOptions }>('options');
      const response = await chrome.runtime.sendMessage<
        OptionsMutationRequest,
        OptionsMutationResponse
      >({
        type: 'ZENDIO_OPTIONS_MUTATION',
        requestId: `sink-setup-${crypto.randomUUID()}`,
        command: {
          kind: 'replace',
          replacement: {
            ...stored.options,
            rest: {
              baseUrl: endpoint,
              httpUrl: endpoint,
              httpsUrl: '',
              vault: 'TitleTest',
              apiKey:
                destination === 'rest' || destination === 'explicit-downloads' ? 'fixture-key' : ''
            },
            vaultRouter: {
              defaultVaultId: 'default',
              vaults: [
                {
                  id: 'default',
                  name: 'Title Test',
                  vault: 'TitleTest',
                  ...(destination === 'local'
                    ? { localFolderId: folderId, localFolderName: 'Title Test' }
                    : {}),
                  enabled: true,
                  isDefault: true,
                  httpUrl: endpoint,
                  httpsUrl: '',
                  apiKey:
                    destination === 'rest' || destination === 'explicit-downloads'
                      ? 'fixture-key'
                      : '',
                  rules: []
                }
              ],
              rules: []
            },
            templates: {
              video: 'Video/{slug}.md',
              article: 'Articles/{slug}.md',
              reading: 'Reading/{slug}.md',
              fragment: 'Fragments/{slug}.md'
            }
          }
        }
      });
      if (!response.success) throw new Error(response.errorCode);
    },
    { endpoint, destination, folderId }
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  const list = async (directory: string): Promise<string[]> => {
    if (destination === 'downloads') return fs.readdir(outputDirectory);
    if (destination === 'rest')
      return [...received.keys()]
        .filter((name) => name.startsWith(`/vault/${directory}/`))
        .map((name) => path.posix.basename(name));
    return page.evaluate(
      async ({ id, directory }) => {
        try {
          let folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(id);
          for (const part of directory.split('/')) folder = await folder.getDirectoryHandle(part);
          const result: string[] = [];
          const hasKeys = (
            handle: FileSystemDirectoryHandle
          ): handle is FileSystemDirectoryHandle & {
            keys(): AsyncIterableIterator<string>;
          } => 'keys' in handle && typeof handle.keys === 'function';
          if (!hasKeys(folder)) throw new Error('Native directory iteration unavailable');
          for await (const key of folder.keys()) result.push(key);
          return result;
        } catch (error) {
          if (error instanceof DOMException && error.name === 'NotFoundError') return [];
          throw error;
        }
      },
      { id: folderId, directory }
    );
  };
  return {
    list,
    holdWriteReply() {
      holdReply = true;
    },
    setWriteStatus(status: number) {
      writeStatus = status;
    },
    setWriteFailureAt(attempt?: number) {
      failWriteAt = attempt;
    },
    get readAttempts() {
      return readAttempts;
    },
    get writeAttempts() {
      return writeAttempts;
    },
    get files() {
      return new Map([...received].map(([key, value]) => [key, value.toString('utf8')]));
    },
    async changeFile(relativePath: string, content: number[] | 'directory' | null): Promise<void> {
      if (destination === 'rest') {
        if (content === 'directory') throw new Error('REST fixture has no native directories');
        if (content === null) received.delete(`/vault/${relativePath}`);
        else received.set(`/vault/${relativePath}`, Buffer.from(content));
        return;
      }
      if (destination !== 'local') throw new Error('Expected a Vault sink');
      await page.evaluate(
        async ({ id, relativePath, content }) => {
          let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(id);
          const parts = relativePath.split('/');
          const name = parts.pop();
          if (!name) throw new Error('Missing fixture filename');
          for (const part of parts)
            directory = await directory.getDirectoryHandle(part, { create: true });
          if (content === null) await directory.removeEntry(name);
          else if (content === 'directory')
            await directory.getDirectoryHandle(name, { create: true });
          else {
            const stream = await (
              await directory.getFileHandle(name, { create: true })
            ).createWritable();
            await stream.write(new Uint8Array(content));
            await stream.close();
          }
        },
        { id: folderId, relativePath, content }
      );
    },
    async readBytes(relativePath: string): Promise<number[] | null> {
      if (destination === 'rest') {
        const content = received.get(`/vault/${relativePath}`);
        return content ? [...content] : null;
      }
      if (destination !== 'local') throw new Error('Expected a Vault sink');
      return page.evaluate(
        async ({ id, relativePath }) => {
          try {
            let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(id);
            const parts = relativePath.split('/');
            const name = parts.pop();
            if (!name) throw new Error('Missing fixture filename');
            for (const part of parts) directory = await directory.getDirectoryHandle(part);
            const file = await (await directory.getFileHandle(name)).getFile();
            return [...new Uint8Array(await file.arrayBuffer())];
          } catch (error) {
            if (error instanceof DOMException && error.name === 'NotFoundError') return null;
            throw error;
          }
        },
        { id: folderId, relativePath }
      );
    },
    async read(relativePath: string, dated = false): Promise<string> {
      if (dated) {
        const directory = path.posix.dirname(relativePath);
        const stem = path.posix.basename(relativePath, '.md');
        const pattern = new RegExp(
          `^${stem}-\\d{4}-\\d{2}-\\d{2}t\\d{2}_\\d{2}_\\d{2}-op_[a-z0-9]{6,24}\\.md$`
        );
        const names = () => list(directory);
        await expect.poll(names).toEqual([expect.stringMatching(pattern)]);
        const filename = (await names()).find((name) => pattern.test(name));
        if (!filename) throw new Error('Missing timestamped title');
        relativePath = `${directory}/${filename}`;
      }
      if (destination === 'rest') {
        await expect.poll(() => [...received.keys()]).toContain(`/vault/${relativePath}`);
        return received.get(`/vault/${relativePath}`)?.toString('utf8') ?? '';
      }
      if (destination === 'local') {
        const read = () =>
          page.evaluate(
            async ({ id, relativePath }) => {
              try {
                let directory = await (
                  await navigator.storage.getDirectory()
                ).getDirectoryHandle(id);
                const parts = relativePath.split('/');
                const name = parts.pop();
                if (!name) throw new Error('Missing note filename');
                for (const part of parts) directory = await directory.getDirectoryHandle(part);
                return await (await (await directory.getFileHandle(name)).getFile()).text();
              } catch (error) {
                if (error instanceof DOMException && error.name === 'NotFoundError') return null;
                throw new Error('Cannot read ' + relativePath + ' (' + String(error) + ')');
              }
            },
            { id: folderId, relativePath }
          );
        await expect.poll(read).not.toBeNull();
        expect(received.size).toBe(0);
        return (await read()) ?? '';
      }
      const filename = path.basename(relativePath);
      await expect.poll(() => fs.readdir(outputDirectory)).toContain(filename);
      expect(received.size).toBe(0);
      return fs.readFile(path.join(outputDirectory, filename), 'utf8');
    },
    async close() {
      if (holdReply) server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  };
}
