import { describe, expect, it, vi } from 'vitest';
import {
  createAnalyticsEventQueue,
  type AnalyticsEventQueueOptions
} from '../../../src/shared/analytics/analyticsQueue';
import type { AnalyticsConfig } from '../../../src/shared/analytics/analyticsConfigContract';
import type { AnalyticsTransportResult } from '../../../src/shared/analytics/analyticsTransport';
import type { PersistedAnalyticsQueueEntry } from '../../../src/shared/analytics/analyticsQueueStorage';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const sent: AnalyticsTransportResult = {
  status: 'sent',
  transportMode: 'proxy',
  responseStatus: 200
};
const failed: AnalyticsTransportResult = {
  status: 'failed',
  transportMode: 'proxy',
  responseStatus: 503
};
function configuration(): AnalyticsConfig {
  return {
    enabled: true,
    debugMode: false,
    measurementId: 'G-ABCD1234',
    transportMode: 'proxy',
    proxyEndpoint: 'https://analytics.example.test/collect',
    clientId: 'synthetic-client',
    userConsent: { analytics: true, errorReporting: true, timestamp: 1, version: '1' },
    reportingInterval: 30000,
    maxErrorsPerSession: 50,
    batchSize: 2
  };
}
function memoryStorage(initial: PersistedAnalyticsQueueEntry[] = []) {
  let persisted = structuredClone(initial);
  return {
    load: vi.fn(() => Promise.resolve(structuredClone(persisted))),
    save: vi.fn((next: readonly PersistedAnalyticsQueueEntry[]) => {
      persisted = structuredClone([...next]);
      return Promise.resolve();
    }),
    clear: vi.fn(() => {
      persisted = [];
      return Promise.resolve();
    }),
    snapshot: () => structuredClone(persisted)
  };
}
const firstEvent: PersistedAnalyticsQueueEntry = {
  id: 'persisted-event',
  eventName: 'support_dislike_clicked',
  enqueuedAt: 100000,
  attemptCount: 0
};

describe('analytics queue concurrent lifetime', () => {
  it('retries a failed persistence operation without sending the confirmed event again', async () => {
    const storage = memoryStorage();
    storage.save.mockRejectedValueOnce(new Error('storage unavailable'));
    const send = vi.fn(() => Promise.resolve(sent));
    const queue = createAnalyticsEventQueue({ getConfig: configuration, send, storage });
    queue.enqueue('support_dislike_clicked');
    await expect(queue.flush({ force: true })).rejects.toThrow('storage unavailable');
    await queue.flush({ force: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(storage.snapshot()).toEqual([]);
  });

  it('retains an unprocessed event after a rejected sender and releases the flush owner', async () => {
    const send = vi
      .fn(() => Promise.resolve(sent))
      .mockRejectedValueOnce(new Error('transport unavailable'));
    const storage = memoryStorage();
    const queue = createAnalyticsEventQueue({ getConfig: configuration, send, storage });
    queue.enqueue('support_dislike_clicked');
    await expect(queue.flush({ force: true })).rejects.toThrow('transport unavailable');
    expect(storage.snapshot()).toHaveLength(1);
    await queue.flush({ force: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(storage.snapshot()).toEqual([]);
  });

  it('does not resurrect an in-flight event evicted by the existing capacity policy', async () => {
    const transport = deferred<AnalyticsTransportResult>();
    const send = vi.fn(() => transport.promise);
    const queue = createAnalyticsEventQueue({ getConfig: configuration, send, maxEntries: 1 });
    queue.enqueue('support_dislike_clicked');
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    queue.enqueue('support_like_clicked', { variant: 'first' });
    transport.resolve(failed);
    await running;
    expect(queue.snapshot().map((entry) => entry.eventName)).toEqual(['support_like_clicked']);
  });

  it('preserves and persists an event added while a previous event is sending', async () => {
    const transport = deferred<AnalyticsTransportResult>();
    const send = vi.fn(() => transport.promise);
    const storage = memoryStorage();
    const queue = createAnalyticsEventQueue({ getConfig: configuration, send, storage });
    queue.enqueue('support_dislike_clicked');
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    queue.enqueue('support_like_clicked', { variant: 'first' });
    transport.resolve(sent);
    expect(await running).toMatchObject({ sent: 1, remaining: 1 });
    expect(queue.snapshot().map((entry) => entry.eventName)).toEqual(['support_like_clicked']);
    expect(storage.snapshot()).toEqual(queue.snapshot());
  });

  it('coalesces concurrent flush callers without duplicating a send', async () => {
    const transport = deferred<AnalyticsTransportResult>();
    const send = vi.fn(() => transport.promise);
    const queue = createAnalyticsEventQueue({ getConfig: configuration, send });
    queue.enqueue('support_dislike_clicked');
    const first = queue.flush({ force: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const second = queue.flush({ force: true });
    transport.resolve(sent);
    const results = await Promise.all([first, second]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(results).toEqual([{ sent: 1, failed: 0, skipped: 0, remaining: 0 }, results[0]]);
  });

  it('honors committed revocation before the next send even while the cached consent is stale', async () => {
    const first = deferred<AnalyticsTransportResult>();
    const cache = configuration();
    let committed = cache;
    const send = vi.fn(() => first.promise);
    const queue = createAnalyticsEventQueue({
      getConfig: () => cache,
      refreshConfig: () => Promise.resolve(committed),
      send
    });
    queue.enqueue('support_dislike_clicked');
    queue.enqueue('support_like_clicked', { variant: 'first' });
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    committed = {
      ...cache,
      enabled: false,
      userConsent: { analytics: false, errorReporting: false, timestamp: 2, version: '1' }
    };
    first.resolve(failed);
    await running;
    expect(send).toHaveBeenCalledOnce();
    expect(queue.snapshot()).toEqual([]);
  });

  it('does not start a request if clear occurred during its consent refresh', async () => {
    const read = deferred<AnalyticsConfig>();
    const refreshConfig = vi.fn(() => read.promise);
    const send = vi.fn(() => Promise.resolve(sent));
    const queue = createAnalyticsEventQueue({ getConfig: configuration, refreshConfig, send });
    queue.enqueue('support_dislike_clicked');
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(refreshConfig).toHaveBeenCalledOnce());
    await queue.clear();
    read.resolve(configuration());
    await running;
    expect(send).not.toHaveBeenCalled();
  });

  it('clear prevents later sends and retry persistence from an old batch', async () => {
    let config = configuration();
    const transport = deferred<AnalyticsTransportResult>();
    const send = vi.fn(() => transport.promise);
    const storage = memoryStorage();
    const queue = createAnalyticsEventQueue({
      getConfig: () => structuredClone(config),
      send,
      storage
    });
    queue.enqueue('support_dislike_clicked');
    queue.enqueue('support_like_clicked', { variant: 'first' });
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    config = {
      ...config,
      enabled: false,
      userConsent: { analytics: false, errorReporting: false, timestamp: 2, version: '1' }
    };
    await queue.clear();
    transport.resolve(failed);
    await running;
    expect(send).toHaveBeenCalledTimes(1);
    expect(queue.size()).toBe(0);
    expect(storage.snapshot()).toEqual([]);
  });

  it('checks current consent before each send even before a storage change callback clears', async () => {
    let config = configuration();
    const transport = deferred<AnalyticsTransportResult>();
    const send = vi.fn(() => transport.promise);
    const queue = createAnalyticsEventQueue({ getConfig: () => structuredClone(config), send });
    queue.enqueue('support_dislike_clicked');
    queue.enqueue('support_like_clicked', { variant: 'first' });
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    config = {
      ...config,
      userConsent: { analytics: false, errorReporting: true, timestamp: 2, version: '1' }
    };
    transport.resolve(failed);
    await running;
    expect(send).toHaveBeenCalledTimes(1);
    expect(queue.size()).toBe(0);
  });

  it('does not restore data from a hydration read that finishes after clear', async () => {
    const load = deferred<PersistedAnalyticsQueueEntry[]>();
    const storage = memoryStorage();
    storage.load.mockReturnValue(load.promise);
    const send = vi.fn(() => Promise.resolve(sent));
    const queue = createAnalyticsEventQueue({
      getConfig: configuration,
      storage,
      send,
      now: () => 100001
    });
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(storage.load).toHaveBeenCalledTimes(1));
    await queue.clear();
    load.resolve([firstEvent]);
    await running;
    expect(send).not.toHaveBeenCalled();
    expect(queue.snapshot()).toEqual([]);
    expect(storage.snapshot()).toEqual([]);
  });

  it('orders clear after a pending storage write so a restart cannot resurrect events', async () => {
    const write = deferred<void>();
    const storage = memoryStorage();
    const save = storage.save.getMockImplementation();
    if (!save) throw new Error('Missing storage fixture writer');
    storage.save.mockImplementationOnce(async (entries) => {
      await write.promise;
      await save(entries);
    });
    const queue = createAnalyticsEventQueue({
      getConfig: configuration,
      storage,
      send: () => Promise.resolve(failed)
    });
    queue.enqueue('support_dislike_clicked');
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(storage.save).toHaveBeenCalledTimes(1));
    const clearing = queue.clear();
    write.resolve();
    await Promise.all([running, clearing]);
    const restarted = createAnalyticsEventQueue({ getConfig: configuration, storage });
    await restarted.hydrate();
    expect(restarted.snapshot()).toEqual([]);
  });

  it('persists new entries admitted while the last storage write is pending', async () => {
    const write = deferred<void>();
    const storage = memoryStorage();
    const save = storage.save.getMockImplementation();
    if (!save) throw new Error('Missing storage fixture writer');
    storage.save.mockImplementationOnce(async (entries) => {
      await write.promise;
      await save(entries);
    });
    const send = vi.fn(() => Promise.resolve(sent));
    const queue = createAnalyticsEventQueue({ getConfig: configuration, storage, send });
    queue.enqueue('support_dislike_clicked');
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(storage.save).toHaveBeenCalledTimes(1));
    queue.enqueue('support_like_clicked', { variant: 'first' });
    const joined = queue.flush();
    write.resolve();
    await Promise.all([running, joined]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(storage.snapshot().map((entry) => entry.eventName)).toEqual(['support_like_clicked']);
  });

  it('allows a fresh queue generation while ignoring the old transport completion', async () => {
    const old = deferred<AnalyticsTransportResult>();
    const send = vi
      .fn<NonNullable<AnalyticsEventQueueOptions['send']>>(() => Promise.resolve(sent))
      .mockReturnValueOnce(old.promise);
    const storage = memoryStorage();
    const queue = createAnalyticsEventQueue({ getConfig: configuration, send, storage });
    queue.enqueue('support_dislike_clicked');
    const running = queue.flush({ force: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await queue.clear();
    queue.enqueue('support_like_clicked', { variant: 'first' });
    await queue.flush({ force: true });
    old.resolve(failed);
    await running;
    expect(send.mock.calls.map((call) => call[0])).toEqual([
      'support_dislike_clicked',
      'support_like_clicked'
    ]);
    expect(storage.snapshot()).toEqual([]);
    expect(queue.size()).toBe(0);
  });
});
