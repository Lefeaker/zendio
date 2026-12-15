import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOCAL_VAULT_WRITE_MESSAGE,
  LOCAL_VAULT_CANCEL_WRITE_MESSAGE,
  type LocalVaultMessageSenderInfo
} from '../../../src/platform/chrome/localVaultOffscreenMessages';

type RuntimeMessageListener = (
  message: object,
  sender: LocalVaultMessageSenderInfo,
  sendResponse: (response?: object) => void
) => boolean;

const extensionId = 'extension-id';
let runtimeMessageListener: RuntimeMessageListener | undefined;

type LocalWriteOptions = Parameters<
  typeof import('../../../src/platform/chrome/localVaultCore').writeLocalVaultFile
>[0];
const writeLocalVaultFileMock = vi.hoisted(() =>
  vi.fn<(options: LocalWriteOptions) => Promise<string | void>>(() => Promise.resolve(undefined))
);

vi.mock('../../../src/platform/chrome/localVaultCore', () => ({
  writeLocalVaultFile: writeLocalVaultFileMock
}));

function installChromeRuntime({
  id,
  getURL = (path = '') => `chrome-extension://${extensionId}/${path}`
}: {
  id?: string;
  getURL?: (path?: string) => string;
} = {}): void {
  runtimeMessageListener = undefined;
  const hasExplicitId = id !== undefined;
  const runtime = {
    getURL: vi.fn(getURL),
    onMessage: {
      addListener: vi.fn((listener: RuntimeMessageListener) => {
        runtimeMessageListener = listener;
      })
    }
  };
  if (hasExplicitId) {
    Object.assign(runtime, { id });
  }

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime
    }
  });
}

async function loadOffscreenListener(): Promise<RuntimeMessageListener> {
  await import('../../../src/offscreen/localVault');
  if (!runtimeMessageListener) {
    throw new Error('local vault offscreen listener was not registered');
  }
  return runtimeMessageListener;
}

function createWriteMessage(): object {
  return {
    type: LOCAL_VAULT_WRITE_MESSAGE,
    folderId: 'folder-1',
    filePath: 'Inbox/test.md',
    contentType: 'text/markdown; charset=utf-8',
    content: { kind: 'text', text: '# Test' }
  };
}

async function dispatchWrite(sender: LocalVaultMessageSenderInfo): Promise<{
  keepAlive: boolean;
  sendResponse: ReturnType<typeof vi.fn>;
}> {
  const listener = await loadOffscreenListener();
  const sendResponse = vi.fn();
  const keepAlive = listener(createWriteMessage(), sender, sendResponse);
  await vi.waitFor(() => {
    expect(sendResponse).toHaveBeenCalled();
  });
  return { keepAlive, sendResponse };
}

describe('local vault offscreen listener', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('honors cancellation delivered before the write without starting the native writer', async () => {
    vi.useFakeTimers();
    const listener = await loadOffscreenListener();
    const control = { requestId: 'early-cancel', deadlineAt: Date.now() + 100 };
    const reply = vi.fn();
    listener({ type: LOCAL_VAULT_CANCEL_WRITE_MESSAGE, ...control }, { id: extensionId }, vi.fn());
    listener({ ...createWriteMessage(), control }, { id: extensionId }, reply);
    await vi.advanceTimersByTimeAsync(0);
    expect(writeLocalVaultFileMock).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith({
      ok: false,
      error: 'REQUEST_CANCELLED',
      interrupted: 'cancelled'
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects an expired write before decoding or writing and removes its control', async () => {
    vi.useFakeTimers();
    const listener = await loadOffscreenListener();
    const reply = vi.fn();
    listener(
      { ...createWriteMessage(), control: { requestId: 'expired', deadlineAt: Date.now() - 1 } },
      { id: extensionId },
      reply
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(writeLocalVaultFileMock).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith({
      ok: false,
      error: 'REQUEST_TIMEOUT',
      interrupted: 'timeout'
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forwards cancellation only to its pending native write', async () => {
    vi.useFakeTimers();
    const listener = await loadOffscreenListener();
    let received: AbortSignal | undefined;
    writeLocalVaultFileMock.mockImplementation(
      (options) =>
        new Promise<void>((_resolve, reject) => {
          received = options.signal;
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true
          });
        })
    );
    const control = { requestId: 'active-write', deadlineAt: Date.now() + 100 };
    const reply = vi.fn();
    listener({ ...createWriteMessage(), control }, { id: extensionId }, reply);
    expect(received?.aborted).toBe(false);
    listener(
      { type: LOCAL_VAULT_CANCEL_WRITE_MESSAGE, ...control },
      { id: 'other-extension' },
      vi.fn()
    );
    expect(received?.aborted).toBe(false);
    listener({ type: LOCAL_VAULT_CANCEL_WRITE_MESSAGE, ...control }, { id: extensionId }, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(received?.aborted).toBe(true);
    expect(reply).toHaveBeenCalledWith({
      ok: false,
      error: 'REQUEST_CANCELLED',
      interrupted: 'cancelled'
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    writeLocalVaultFileMock.mockResolvedValue(undefined);
    installChromeRuntime({ id: extensionId });
  });

  it('returns false for invalid message shapes', async () => {
    const listener = await loadOffscreenListener();
    const sendResponse = vi.fn();

    expect(listener({ type: 'OTHER_MESSAGE' }, { id: extensionId }, sendResponse)).toBe(false);

    expect(sendResponse).not.toHaveBeenCalled();
    expect(writeLocalVaultFileMock).not.toHaveBeenCalled();
  });

  it('accepts same-extension sender and sends ok', async () => {
    const { keepAlive, sendResponse } = await dispatchWrite({
      id: extensionId,
      origin: `chrome-extension://${extensionId}`,
      url: `chrome-extension://${extensionId}/offscreen/local-vault.html`
    });

    expect(keepAlive).toBe(true);
    expect(writeLocalVaultFileMock).toHaveBeenCalledTimes(1);
    expect(writeLocalVaultFileMock).toHaveBeenCalledWith({
      folderId: 'folder-1',
      filePath: 'Inbox/test.md',
      contentType: 'text/markdown; charset=utf-8',
      content: '# Test'
    });
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
  });

  it('acknowledges a renamed note with the actual local path', async () => {
    const filePath = 'Inbox/test (1).md';
    writeLocalVaultFileMock.mockResolvedValueOnce(filePath);
    const { sendResponse } = await dispatchWrite({ id: extensionId });
    expect(sendResponse).toHaveBeenCalledWith({ ok: true, filePath });
    expect(writeLocalVaultFileMock).toHaveBeenCalledTimes(1);
  });

  it('accepts same-extension service worker sender with matching id and no tab', async () => {
    const { keepAlive, sendResponse } = await dispatchWrite({ id: extensionId });

    expect(keepAlive).toBe(true);
    expect(writeLocalVaultFileMock).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
  });

  it('rejects sender with a different extension id', async () => {
    const { keepAlive, sendResponse } = await dispatchWrite({ id: 'other-extension' });

    expect(keepAlive).toBe(true);
    expect(writeLocalVaultFileMock).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({
      ok: false,
      error: 'Untrusted local vault write sender.'
    });
  });

  it('rejects content-script sender with a tab even when id matches', async () => {
    const { keepAlive, sendResponse } = await dispatchWrite({
      id: extensionId,
      tab: { id: 1 }
    });

    expect(keepAlive).toBe(true);
    expect(writeLocalVaultFileMock).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({
      ok: false,
      error: 'Untrusted local vault write sender.'
    });
  });

  it('rejects sender with external url or origin', async () => {
    const { keepAlive, sendResponse } = await dispatchWrite({
      id: extensionId,
      origin: 'https://example.com',
      url: 'https://example.com/page'
    });

    expect(keepAlive).toBe(true);
    expect(writeLocalVaultFileMock).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({
      ok: false,
      error: 'Untrusted local vault write sender.'
    });
  });

  it('rejects valid write messages when runtime id and extension origin evidence are missing', async () => {
    installChromeRuntime({
      id: undefined,
      getURL: () => {
        throw new Error('runtime URL unavailable');
      }
    });

    const { keepAlive, sendResponse } = await dispatchWrite({ id: extensionId });

    expect(keepAlive).toBe(true);
    expect(writeLocalVaultFileMock).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({
      ok: false,
      error: 'Untrusted local vault write sender.'
    });
  });

  it('preserves error response when writeLocalVaultFile throws', async () => {
    writeLocalVaultFileMock.mockRejectedValue(new Error('disk full'));

    const { keepAlive, sendResponse } = await dispatchWrite({ id: extensionId });

    expect(keepAlive).toBe(true);
    expect(writeLocalVaultFileMock).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith({ ok: false, error: 'disk full' });
  });
});
