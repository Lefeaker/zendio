import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeLocalVaultFileInOffscreen } from '../../../../src/platform/chrome/localVaultOffscreenClient';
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
