import type { WriteLocalVaultFileOptions } from '../interfaces/fileSystemAccess';
import {
  LOCAL_VAULT_OFFSCREEN_PATH,
  LOCAL_VAULT_WRITE_MESSAGE,
  LOCAL_VAULT_CANCEL_WRITE_MESSAGE,
  serializeLocalVaultContent,
  type LocalVaultWriteResponse
} from './localVaultOffscreenMessages';

import { REST_WRITE_TIMEOUT_MS } from '../../shared/interfaces/restClient';
import { withRequestDeadline, RequestInterruptedError } from '../../shared/utils/requestDeadline';

type OffscreenReason = 'LOCAL_STORAGE' | 'WORKERS';

interface OffscreenApi {
  hasDocument?(): Promise<boolean>;
  createDocument(options: {
    url: string;
    reasons: OffscreenReason[];
    justification: string;
  }): Promise<void>;
}

interface RuntimeContext {
  contextType?: string;
  documentUrl?: string;
}

interface RuntimeApi {
  getURL(path: string): string;
  getContexts?(filter: {
    contextTypes: string[];
    documentUrls: string[];
  }): Promise<RuntimeContext[]>;
  sendMessage<TResponse = unknown>(message: unknown): Promise<TResponse>;
}

interface ChromeOffscreenApi {
  offscreen?: OffscreenApi;
  runtime?: RuntimeApi;
}

const OFFSCREEN_JUSTIFICATION =
  'Keep the granted directory handle for exports and run URL routing expressions in a terminable worker.';

interface Discovery {
  controller: AbortController;
  result: Promise<boolean>;
  waiters: number;
}
const pending = new WeakMap<OffscreenApi, Discovery>();
const createdHere = new WeakSet<OffscreenApi>();

function getChromeOffscreenApi(): ChromeOffscreenApi | null {
  const candidate = (globalThis as unknown as { chrome?: ChromeOffscreenApi }).chrome;
  return candidate?.runtime ? candidate : null;
}

async function hasOffscreenDocument(
  runtime: RuntimeApi,
  offscreen: OffscreenApi
): Promise<boolean> {
  if (typeof runtime.getContexts === 'function') {
    const contexts = await runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [runtime.getURL(LOCAL_VAULT_OFFSCREEN_PATH)]
    });
    return contexts.length > 0;
  }
  if (offscreen.hasDocument) return offscreen.hasDocument();
  const { clients } = globalThis as typeof globalThis & {
    clients?: {
      matchAll(options: { includeUncontrolled: boolean }): Promise<Array<{ url: string }>>;
    };
  };
  if (clients?.matchAll) {
    const url = runtime.getURL(LOCAL_VAULT_OFFSCREEN_PATH);
    return (await clients.matchAll({ includeUncontrolled: true })).some(
      (client) => client.url === url
    );
  }
  // Old extension pages may expose no discovery API. Only remember a
  // successful creation in this context, never a failed attempt.
  return createdHere.has(offscreen);
}

async function ensureDocument(
  runtime: RuntimeApi,
  offscreen: OffscreenApi,
  current: () => boolean
) {
  if (await hasOffscreenDocument(runtime, offscreen)) return true;
  if (!current()) return false;
  try {
    await offscreen.createDocument({
      url: LOCAL_VAULT_OFFSCREEN_PATH,
      reasons: ['LOCAL_STORAGE', 'WORKERS'],
      justification: OFFSCREEN_JUSTIFICATION
    });
    if (current()) createdHere.add(offscreen);
  } catch (error) {
    // An options page and a service worker do not share the pending map.
    if (!(await hasOffscreenDocument(runtime, offscreen))) throw error;
  }
  return true;
}

export async function ensureLocalVaultOffscreenDocument(signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const api = getChromeOffscreenApi();
  const offscreen = api?.offscreen;
  if (!api?.runtime || !offscreen?.createDocument) return false;
  const runtime = api.runtime;
  let discovery = pending.get(offscreen);
  if (!discovery) {
    const current = () => pending.get(offscreen) === discovery;
    const controller = new AbortController();
    const result = withRequestDeadline(REST_WRITE_TIMEOUT_MS, { signal: controller.signal }, () =>
      ensureDocument(runtime, offscreen, current)
    ).finally(() => {
      if (current()) pending.delete(offscreen);
    });
    discovery = { controller, result, waiters: 0 };
    pending.set(offscreen, discovery);
  }
  const active = discovery;
  active.waiters++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (--active.waiters === 0 && pending.get(offscreen) === active) {
      pending.delete(offscreen);
      active.controller.abort();
    }
  };
  signal?.addEventListener('abort', release, { once: true });
  try {
    return await active.result;
  } finally {
    signal?.removeEventListener('abort', release);
    release();
  }
}

export async function writeLocalVaultFileInOffscreen(
  options: WriteLocalVaultFileOptions
): Promise<string | void> {
  const deadlineAt = options.deadlineAt ?? Date.now() + REST_WRITE_TIMEOUT_MS;
  return withRequestDeadline(REST_WRITE_TIMEOUT_MS, { ...options, deadlineAt }, async (request) => {
    const chromeApi = getChromeOffscreenApi();
    const runtime = chromeApi?.runtime;
    if (!runtime || !(await ensureLocalVaultOffscreenDocument(request.signal))) {
      throw new Error('Local vault offscreen writer is not available.');
    }
    request.check();
    const content = await serializeLocalVaultContent(options.content, options.contentType);
    request.check();
    const control = { requestId: crypto.randomUUID(), deadlineAt };
    const cancel = () => {
      void runtime
        .sendMessage({ type: LOCAL_VAULT_CANCEL_WRITE_MESSAGE, ...control })
        .catch(() => undefined);
    };
    request.signal.addEventListener('abort', cancel, { once: true });
    let acknowledged = false;
    try {
      request.check();
      const response = await runtime.sendMessage<LocalVaultWriteResponse>({
        type: LOCAL_VAULT_WRITE_MESSAGE,
        folderId: options.folderId,
        filePath: options.filePath,
        contentType: options.contentType,
        content,
        control
      });
      acknowledged = !!response;
      request.check();
      if (response?.interrupted)
        throw new RequestInterruptedError(response.interrupted === 'timeout');
      if (!response?.ok) throw new Error(response?.error || 'Local vault offscreen writer failed.');
      return response.filePath;
    } catch (error) {
      // Invalidate the legacy hint for the next operation. Never replay a write.
      if (!acknowledged && chromeApi?.offscreen) createdHere.delete(chromeApi.offscreen);
      throw error;
    } finally {
      request.signal.removeEventListener('abort', cancel);
    }
  });
}
