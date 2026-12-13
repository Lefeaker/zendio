import { hasConsentForAnalyticsEvent } from './analyticsConsent';
import { isAllowedAnalyticsEventName, parseAnalyticsEventParams } from './analyticsSanitizers';
import type { AnalyticsEventName, AnalyticsPrimitive } from './eventCatalog';
import {
  boundPersistedAnalyticsQueueEntries,
  clonePersistedAnalyticsQueueEntry,
  DEFAULT_ANALYTICS_QUEUE_MAX_AGE_MS,
  resolveAnalyticsQueueRetryBackoffMs,
  type AnalyticsQueueStorage,
  type PersistedAnalyticsQueueEntry
} from './analyticsQueueStorage';
import { sendAnalyticsTransportEvent, type AnalyticsTransportResult } from './analyticsTransport';
import type { AnalyticsConfig } from './analyticsConfigContract';

const DEFAULT_ANALYTICS_QUEUE_MAX_ENTRIES = 50;

export interface AnalyticsQueueEntry<
  EventName extends AnalyticsEventName = AnalyticsEventName
> extends PersistedAnalyticsQueueEntry {
  eventName: EventName;
}

export interface AnalyticsQueueFlushResult {
  sent: number;
  skipped: number;
  failed: number;
  remaining: number;
}

export interface AnalyticsEventQueueOptions {
  getConfig: () => AnalyticsConfig;
  refreshConfig?: () => Promise<AnalyticsConfig>;
  send?: (
    eventName: AnalyticsEventName,
    params: Record<string, AnalyticsPrimitive> | undefined,
    config: AnalyticsConfig
  ) => Promise<AnalyticsTransportResult>;
  now?: () => number;
  storage?: AnalyticsQueueStorage;
  maxEntries?: number;
  maxAgeMs?: number;
  retryBackoffMs?: (attemptCount: number) => number;
}

export interface AnalyticsEventQueue {
  hydrate: () => Promise<void>;
  enqueue: <EventName extends AnalyticsEventName>(
    eventName: EventName,
    params?: Record<string, unknown>
  ) => boolean;
  flush: (options?: { force?: boolean }) => Promise<AnalyticsQueueFlushResult>;
  clear: () => Promise<void>;
  size: () => number;
  snapshot: () => readonly AnalyticsQueueEntry[];
}

export function createAnalyticsEventQueue(
  options: AnalyticsEventQueueOptions
): AnalyticsEventQueue {
  const now = options.now ?? Date.now;
  const send = options.send ?? sendAnalyticsTransportEvent;
  const readConsentConfig = options.refreshConfig ?? options.getConfig;
  const storage = options.storage;
  const maxEntries = normalizePositiveInteger(
    options.maxEntries,
    DEFAULT_ANALYTICS_QUEUE_MAX_ENTRIES
  );
  const maxAgeMs = normalizePositiveInteger(options.maxAgeMs, DEFAULT_ANALYTICS_QUEUE_MAX_AGE_MS);
  const bound = (values: readonly AnalyticsQueueEntry[]) =>
    boundPersistedAnalyticsQueueEntries(values, now(), maxEntries, maxAgeMs);
  let entries: AnalyticsQueueEntry[] = [];
  let lastFlushAt = 0;
  let entrySequence = 0;
  let generation = 0;
  let hydrated = false;
  let hydrationPromise: Promise<void> | null = null;
  let activeFlush: Promise<AnalyticsQueueFlushResult> | null = null;
  let storageTail = Promise.resolve();

  // Storage is ordered independently of transport, so clear never waits for a network reply.
  function writeStorage(operation: () => Promise<void>): Promise<void> {
    const completion = storageTail.then(operation);
    storageTail = completion.catch(() => undefined);
    return completion;
  }
  function persistEntries(expectedGeneration: number): Promise<void> {
    return writeStorage(async () => {
      if (!storage) return;
      while (expectedGeneration === generation) {
        const snapshot = entries;
        await storage.save(snapshot.map(clonePersistedAnalyticsQueueEntry));
        if (snapshot === entries) return;
      }
    });
  }
  async function hydrate(): Promise<void> {
    if (hydrated || !storage) {
      hydrated = true;
      return;
    }
    if (hydrationPromise) return hydrationPromise;
    const expectedGeneration = generation;
    const loading = (async () => {
      const loaded = await storage.load();
      if (expectedGeneration !== generation) return;
      entries = bound([...loaded.map(clonePersistedAnalyticsQueueEntry), ...entries]);
      hydrated = true;
    })();
    hydrationPromise = loading;
    try {
      await loading;
    } finally {
      if (hydrationPromise === loading) hydrationPromise = null;
    }
  }
  async function flushBatch(
    expectedGeneration: number,
    force: boolean
  ): Promise<AnalyticsQueueFlushResult> {
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    await hydrate();
    if (expectedGeneration !== generation)
      return { sent, skipped, failed, remaining: entries.length };
    const batchConfig = options.getConfig();
    const currentTime = now();
    const reportingInterval = normalizePositiveInteger(batchConfig.reportingInterval, 30000);
    const batchSize = normalizePositiveInteger(batchConfig.batchSize, 1);
    entries = bound(entries);
    const rateLimited = !force && lastFlushAt > 0 && currentTime - lastFlushAt < reportingInterval;
    const batch = rateLimited
      ? []
      : entries
          .filter(
            (entry) => entry.nextAttemptAt === undefined || entry.nextAttemptAt <= currentTime
          )
          .slice(0, batchSize);
    if (!batch.length && entries.length) skipped = 1;
    try {
      for (const entry of batch) {
        if (expectedGeneration !== generation) break;
        const config = await readConsentConfig();
        if (expectedGeneration !== generation) break;
        if (!entries.includes(entry)) continue;
        if (!hasConsentForAnalyticsEvent(config, entry.eventName)) {
          entries = entries.filter((item) => item !== entry);
          skipped += 1;
          continue;
        }
        const result = await send(entry.eventName, entry.params, config);
        if (result.status === 'sent') sent += 1;
        else if (result.status === 'failed') failed += 1;
        else skipped += 1;
        if (expectedGeneration !== generation) break;
        const mayRetry =
          result.status === 'failed' &&
          hasConsentForAnalyticsEvent(await readConsentConfig(), entry.eventName);
        if (expectedGeneration !== generation) break;
        // Replace only this batch member; later enqueues and capacity evictions remain authoritative.
        if (mayRetry) {
          entries = entries.map((item) =>
            item !== entry
              ? item
              : {
                  ...entry,
                  attemptCount: entry.attemptCount + 1,
                  nextAttemptAt:
                    currentTime +
                    resolveAnalyticsQueueRetryBackoffMs(
                      entry.attemptCount + 1,
                      reportingInterval,
                      options.retryBackoffMs
                    )
                }
          );
        } else {
          entries = entries.filter((item) => item !== entry);
        }
      }
    } finally {
      if (expectedGeneration === generation) {
        if (batch.length) lastFlushAt = currentTime;
        await persistEntries(expectedGeneration);
      }
    }
    return { sent, skipped, failed, remaining: entries.length };
  }

  return {
    hydrate,
    enqueue(eventName, params) {
      if (!isAllowedAnalyticsEventName(eventName)) return false;
      const parsedParams = parseAnalyticsEventParams(eventName, params ?? {});
      if (parsedParams === null) return false;
      entries = bound([
        ...entries,
        {
          id: `analytics-queue-${now()}-${entrySequence++}`,
          eventName,
          enqueuedAt: now(),
          attemptCount: 0,
          ...(Object.keys(parsedParams).length > 0 ? { params: parsedParams } : {})
        }
      ]);
      return true;
    },
    flush(flushOptions = {}) {
      if (activeFlush) return activeFlush;
      const flushing = flushBatch(generation, flushOptions.force === true).finally(() => {
        if (activeFlush === flushing) activeFlush = null;
      });
      activeFlush = flushing;
      return flushing;
    },
    clear() {
      generation += 1;
      entries = [];
      lastFlushAt = 0;
      hydrated = true;
      hydrationPromise = null;
      activeFlush = null;
      return writeStorage(() => storage?.clear() ?? Promise.resolve());
    },
    size: () => entries.length,
    snapshot: () => entries.map(clonePersistedAnalyticsQueueEntry)
  };
}

function normalizePositiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
