import { runUrlWorker } from '../../../../src/platform/shared/vaultUrlWorker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureLocalVaultOffscreenDocument,
  writeLocalVaultFileInOffscreen
} from '../../../../src/platform/chrome/localVaultOffscreenClient';
import {
  parseLocalVaultMessage,
  LOCAL_VAULT_WRITE_MESSAGE,
  LOCAL_VAULT_CANCEL_WRITE_MESSAGE
} from '../../../../src/platform/chrome/localVaultOffscreenMessages';

function install(sendMessage: (message: object) => Promise<object>) {
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: (path: string) => `chrome-extension://audit/${path}`,
      getContexts: () => Promise.resolve([{}]),
      sendMessage
    },
    offscreen: { createDocument: vi.fn() }
  });
}
const base = {
  folderId: 'folder',
  filePath: 'note.md',
  content: 'body',
  contentType: 'text/markdown'
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('offscreen write transport lifetime', () => {
  it('returns the renamed path from the offscreen writer', async () => {
    install(() => Promise.resolve({ ok: true, filePath: 'note (1).md' }));
    await expect(writeLocalVaultFileInOffscreen(base)).resolves.toBe('note (1).md');
  });

  it('does not dispatch a late serialized Blob after cancellation', async () => {
    const send = vi.fn<(message: object) => Promise<object>>().mockResolvedValue({ ok: true });
    install(send);
    const blob = new Blob(['bytes']);
    let finish = (_buffer: ArrayBuffer) => {};
    const read = vi.spyOn(blob, 'arrayBuffer').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const controller = new AbortController();
    const pending = writeLocalVaultFileInOffscreen({
      ...base,
      content: blob,
      signal: controller.signal
    });
    const assertion = expect(pending).rejects.toMatchObject({
      name: 'RequestInterruptedError',
      timedOut: false
    });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    controller.abort();
    await assertion;
    finish(new ArrayBuffer(5));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send).not.toHaveBeenCalled();
  });

  it('cancels exactly the dispatched request and ignores its late acknowledgement', async () => {
    const messages: object[] = [];
    let finish = (_response: object) => {};
    install((message) => {
      messages.push(message);
      return parseLocalVaultMessage(message)?.type === LOCAL_VAULT_WRITE_MESSAGE
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve({ ok: true });
    });
    const controller = new AbortController();
    const deadlineAt = Date.now() + 60_000;
    const pending = writeLocalVaultFileInOffscreen({
      ...base,
      signal: controller.signal,
      deadlineAt
    });
    const assertion = expect(pending).rejects.toMatchObject({
      name: 'RequestInterruptedError',
      timedOut: false
    });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    controller.abort();
    await assertion;
    expect(messages).toHaveLength(2);
    const write = parseLocalVaultMessage(messages[0]),
      cancel = parseLocalVaultMessage(messages[1]);
    if (
      write?.type !== LOCAL_VAULT_WRITE_MESSAGE ||
      cancel?.type !== LOCAL_VAULT_CANCEL_WRITE_MESSAGE
    )
      throw new Error('Missing transport controls');
    expect(cancel.requestId).toBe(write.control?.requestId);
    expect(cancel.deadlineAt).toBe(deadlineAt);
    finish({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(messages).toHaveLength(2);
  });

  it('retains a remote timeout category', async () => {
    install(() => Promise.resolve({ ok: false, interrupted: 'timeout', error: 'REQUEST_TIMEOUT' }));
    await expect(writeLocalVaultFileInOffscreen(base)).rejects.toMatchObject({
      name: 'RequestInterruptedError',
      timedOut: true
    });
  });
});

describe('offscreen discovery across Chromium versions', () => {
  it('deduplicates simultaneous and subsequent opens without getContexts', async () => {
    const createDocument = vi.fn(() => Promise.resolve());
    vi.stubGlobal('chrome', { runtime: {}, offscreen: { createDocument } });
    await Promise.all([ensureLocalVaultOffscreenDocument(), ensureLocalVaultOffscreenDocument()]);
    await ensureLocalVaultOffscreenDocument();
    expect(createDocument).toHaveBeenCalledTimes(1);
  });
  it('recognizes a document created by another context and reopens it after closure', async () => {
    let exists = true;
    const createDocument = vi.fn(() => Promise.resolve());
    vi.stubGlobal('chrome', {
      runtime: {},
      offscreen: { createDocument, hasDocument: () => Promise.resolve(exists) }
    });
    await ensureLocalVaultOffscreenDocument();
    expect(createDocument).not.toHaveBeenCalled();
    exists = false;
    await ensureLocalVaultOffscreenDocument();
    expect(createDocument).toHaveBeenCalledTimes(1);
  });
  it('does not recreate a live legacy document after an acknowledged write error', async () => {
    const createDocument = vi.fn(() => Promise.resolve());
    const sendMessage = vi.fn(() => Promise.resolve({ ok: false, error: 'write failed' }));
    vi.stubGlobal('chrome', { runtime: { sendMessage }, offscreen: { createDocument } });
    await expect(writeLocalVaultFileInOffscreen(base)).rejects.toThrow('write failed');
    await ensureLocalVaultOffscreenDocument();
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
  it('recognizes the exact offscreen page in service worker clients', async () => {
    const createDocument = vi.fn(() => Promise.resolve());
    const getURL = (path: string) => 'chrome-extension://test/' + path;
    vi.stubGlobal('chrome', { runtime: { getURL }, offscreen: { createDocument } });
    vi.stubGlobal('clients', {
      matchAll: () => Promise.resolve([{ url: getURL('offscreen/local-vault.html') }])
    });
    await ensureLocalVaultOffscreenDocument();
    expect(createDocument).not.toHaveBeenCalled();
  });
  it('retries failed creation and only accepts a race with verified presence', async () => {
    const hasDocument = vi.fn(() => Promise.resolve(false));
    const createDocument = vi.fn(() => Promise.reject(new Error('denied')));
    vi.stubGlobal('chrome', { runtime: {}, offscreen: { createDocument, hasDocument } });
    await expect(ensureLocalVaultOffscreenDocument()).rejects.toThrow('denied');
    hasDocument.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(ensureLocalVaultOffscreenDocument()).resolves.toBe(true);
    expect(createDocument).toHaveBeenCalledTimes(2);
  });
});

it('first discovery never settles; next request must resume after timeout', async () => {
  vi.useFakeTimers();
  const getContexts = vi
    .fn()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue([{}]);
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('chrome', {
    runtime: { getURL: (p: string) => 'chrome-extension://test/' + p, getContexts, sendMessage },
    offscreen: { createDocument: vi.fn() }
  });
  const run = () =>
    writeLocalVaultFileInOffscreen({ ...base, deadlineAt: Date.now() + 150 }).then(
      () => 'saved',
      (err: unknown) => (err instanceof Error ? err.name : String(err))
    );
  const a = run();
  await vi.advanceTimersByTimeAsync(200);
  const b = run();
  await vi.advanceTimersByTimeAsync(200);
  expect(await a).toBe('RequestInterruptedError');
  expect(await b).toBe('saved');
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it('keeps discovery alive for a second caller when the first aborts', async () => {
  let release: (items: object[]) => void = () => {
    throw new Error('No request');
  };
  const getContexts = vi.fn(
    () =>
      new Promise<object[]>((resolve) => {
        release = resolve;
      })
  );
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('chrome', {
    runtime: { getURL: (p: string) => 'chrome-extension://test/' + p, getContexts, sendMessage },
    offscreen: { createDocument: vi.fn() }
  });
  const controller = new AbortController();
  const first = writeLocalVaultFileInOffscreen({ ...base, signal: controller.signal });
  const second = writeLocalVaultFileInOffscreen(base);
  await vi.waitFor(() => expect(getContexts).toHaveBeenCalledOnce());
  controller.abort();
  await expect(first).rejects.toMatchObject({ timedOut: false });
  release([{}]);
  await second;
  expect(getContexts).toHaveBeenCalledOnce();
  expect(sendMessage).toHaveBeenCalledOnce();
});

describe('offscreen URL expression worker lifetime', () => {
  it('terminates a stalled worker and accepts a later request without reusing its result', async () => {
    vi.useFakeTimers();
    const terminate = vi.fn();
    let reply = false;
    vi.stubGlobal(
      'Worker',
      class {
        onmessage?: (event: MessageEvent<number>) => void;
        terminate = terminate;
        postMessage() {
          if (reply) this.onmessage?.(new MessageEvent('message', { data: 0 }));
        }
      }
    );
    const batch = { url: 'https://example.test/docs/3', patterns: ['docs/[0-9]+'] };
    try {
      const expires = expect(runUrlWorker('worker.js', batch)).rejects.toThrow(
        'ROUTING_WORKER_FAILED'
      );
      await vi.advanceTimersByTimeAsync(750);
      await expires;
      expect(terminate).toHaveBeenCalledTimes(1);
      reply = true;
      await expect(runUrlWorker('worker.js', batch)).resolves.toBe(0);
      expect(terminate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
