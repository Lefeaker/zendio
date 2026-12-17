import type {
  VideoScreenshotCacheRepositoryOptions,
  VideoScreenshotCacheRepository
} from '../../shared/videoScreenshotCache/contracts';
import type { StorageAreaService } from '../../platform/interfaces/storage';
import type { VideoCaptureScreenshot } from '../../shared/videoScreenshotCache/types';
import {
  buildVideoScreenshotCacheRef,
  matchesVideoScreenshotCacheRef,
  requireVideoScreenshotCacheIndexEntry
} from '../../shared/videoScreenshotCache/policy';
import type {
  VideoScreenshotCacheBlobEntry,
  VideoScreenshotCacheBlobStore
} from '../../shared/videoScreenshotCache/store';
import {
  loadLegacyVideoScreenshotCacheEntry,
  pruneLegacyVideoScreenshotCache,
  removeLegacyVideoScreenshotCacheKeys,
  saveLegacyVideoScreenshotCacheEntry
} from './legacyRepository';
import {
  VIDEO_SCREENSHOT_CACHE_MAX_CONTENT_BYTES,
  VIDEO_SCREENSHOT_CACHE_MAX_GLOBAL_ENTRIES,
  VIDEO_SCREENSHOT_CACHE_MAX_PAGE_ENTRIES,
  VIDEO_SCREENSHOT_CACHE_TTL_MS,
  createVideoScreenshotCacheStorageKey,
  isVideoScreenshotCachePageKey,
  normalizeVideoScreenshotCacheRef,
  type VideoScreenshotCacheIndexEntry,
  type VideoScreenshotCacheRef
} from '../../shared/videoScreenshotCache/types';

const VIDEO_SCREENSHOT_CACHE_SERIALIZE_FAILED = 'VIDEO_SCREENSHOT_CACHE_SERIALIZE_FAILED';
const VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED = 'VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED';

export interface VideoScreenshotCacheRepositoryDependencies {
  blobStore: VideoScreenshotCacheBlobStore;
  protectedKeys?: ReadonlySet<string>;
  legacyArea?: StorageAreaService;
}

interface ResolvedOptions {
  ttlMs: number;
  maxGlobalEntries: number;
  maxPageEntries: number;
  maxContentBytes: number;
  now: () => number;
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

function resolveOptions(options: VideoScreenshotCacheRepositoryOptions): ResolvedOptions {
  return {
    ttlMs: normalizePositiveInteger(options.ttlMs, VIDEO_SCREENSHOT_CACHE_TTL_MS),
    maxGlobalEntries: normalizePositiveInteger(
      options.maxGlobalEntries,
      VIDEO_SCREENSHOT_CACHE_MAX_GLOBAL_ENTRIES
    ),
    maxPageEntries: normalizePositiveInteger(
      options.maxPageEntries,
      VIDEO_SCREENSHOT_CACHE_MAX_PAGE_ENTRIES
    ),
    maxContentBytes: normalizePositiveInteger(
      options.maxContentBytes,
      VIDEO_SCREENSHOT_CACHE_MAX_CONTENT_BYTES
    ),
    now: options.now ?? (() => Date.now())
  };
}

function hasBlobContent(
  screenshot: VideoCaptureScreenshot
): screenshot is VideoCaptureScreenshot & {
  content: NonNullable<VideoCaptureScreenshot['content']>;
} {
  return screenshot.content?.kind === 'blob';
}

function isStorageAreaService(
  value: StorageAreaService | VideoScreenshotCacheRepositoryDependencies
): value is StorageAreaService {
  return typeof (value as StorageAreaService).get === 'function';
}

function createMutationSerializer() {
  let chain = Promise.resolve();
  return async function runSerialized<T>(operation: () => Promise<T>): Promise<T> {
    const current = chain.then(operation, operation);
    chain = current.then(
      () => undefined,
      () => undefined
    );
    return current;
  };
}

function buildEntryMetadata(
  pageKey: string,
  captureId: string,
  screenshot: Pick<VideoCaptureScreenshot, 'id' | 'fileName' | 'mimeType' | 'capturedAt'>,
  byteLength: number,
  options: ResolvedOptions,
  operationTime: number
): VideoScreenshotCacheIndexEntry {
  const writeTime = Math.max(operationTime, screenshot.capturedAt);
  return requireVideoScreenshotCacheIndexEntry({
    schemaVersion: 1,
    key: createVideoScreenshotCacheStorageKey({
      pageKey,
      captureId,
      screenshotId: screenshot.id
    }),
    pageKey,
    captureId,
    id: screenshot.id,
    fileName: screenshot.fileName,
    mimeType: screenshot.mimeType,
    byteLength,
    capturedAt: screenshot.capturedAt,
    createdAt: writeTime,
    updatedAt: writeTime,
    expiresAt: writeTime + options.ttlMs
  });
}

function tryBuildEntryMetadata(
  pageKey: string,
  captureId: string,
  screenshot: Pick<VideoCaptureScreenshot, 'id' | 'fileName' | 'mimeType' | 'capturedAt'>,
  byteLength: number,
  options: ResolvedOptions,
  operationTime: number
): VideoScreenshotCacheIndexEntry | null {
  try {
    return buildEntryMetadata(pageKey, captureId, screenshot, byteLength, options, operationTime);
  } catch {
    return null;
  }
}

function toScreenshot(
  entry: Pick<
    VideoScreenshotCacheIndexEntry,
    'id' | 'fileName' | 'mimeType' | 'capturedAt' | 'byteLength'
  >,
  blob: Blob
): VideoCaptureScreenshot {
  return {
    id: entry.id,
    fileName: entry.fileName,
    mimeType: entry.mimeType,
    capturedAt: entry.capturedAt,
    content: {
      kind: 'blob',
      blob,
      byteLength: entry.byteLength
    }
  };
}

export function createVideoScreenshotCacheRepository(
  area: StorageAreaService,
  options?: VideoScreenshotCacheRepositoryOptions
): VideoScreenshotCacheRepository;
export function createVideoScreenshotCacheRepository(
  dependencies: VideoScreenshotCacheRepositoryDependencies,
  options?: VideoScreenshotCacheRepositoryOptions
): VideoScreenshotCacheRepository;
export function createVideoScreenshotCacheRepository(
  target: StorageAreaService | VideoScreenshotCacheRepositoryDependencies,
  options: VideoScreenshotCacheRepositoryOptions = {}
): VideoScreenshotCacheRepository {
  const resolved = resolveOptions(options);
  const legacyMode = isStorageAreaService(target);
  const legacyArea = legacyMode ? target : target.legacyArea;
  const legacyStore = legacyMode ? target : undefined;
  const protectedKeys = legacyMode ? undefined : target.protectedKeys;
  const blobStore = legacyMode ? undefined : target.blobStore;
  const runBlobMutation = legacyMode ? undefined : createMutationSerializer();

  async function prune(applyLimits: boolean): Promise<void> {
    if (blobStore && runBlobMutation) {
      await runBlobMutation(async () => {
        const result = await blobStore.prune({
          now: resolved.now(),
          protectedKeys,
          maxGlobalEntries: resolved.maxGlobalEntries,
          maxPageEntries: resolved.maxPageEntries,
          applyLimits
        });
        await removeLegacyVideoScreenshotCacheKeys(legacyArea, result.removedKeys);
      });
      return;
    }
    if (!legacyStore) {
      return;
    }
    await pruneLegacyVideoScreenshotCache(legacyStore, resolved, applyLimits);
  }

  async function removeMany(refs: readonly VideoScreenshotCacheRef[]) {
    const valid = refs
      .map((ref) => normalizeVideoScreenshotCacheRef(ref))
      .filter(
        (ref): ref is VideoScreenshotCacheRef => ref !== null && !protectedKeys?.has(ref.key)
      );
    if (!valid.length) return;
    const keys = valid.map((ref) => ref.key);
    if (blobStore && runBlobMutation) {
      await runBlobMutation(async () => {
        await blobStore.deleteMatching(valid);
        await removeLegacyVideoScreenshotCacheKeys(legacyArea, keys, valid);
      });
    } else await removeLegacyVideoScreenshotCacheKeys(legacyStore, keys, valid);
  }
  return {
    async save(input) {
      const { pageKey, captureId, screenshot } = input;
      if (!isVideoScreenshotCachePageKey(pageKey)) {
        return { status: 'skipped', reason: 'invalid-metadata', field: 'pageKey' };
      }
      if (!hasBlobContent(screenshot)) {
        return { status: 'skipped', reason: 'missing-blob-content' };
      }

      const operationTime = resolved.now();
      if (legacyMode) {
        if (!legacyStore) {
          return {
            status: 'skipped',
            reason: 'serialize-failed',
            error: VIDEO_SCREENSHOT_CACHE_SERIALIZE_FAILED
          };
        }
        return saveLegacyVideoScreenshotCacheEntry(
          legacyStore,
          {
            pageKey,
            captureId,
            screenshot
          },
          resolved,
          operationTime,
          (byteLength) =>
            tryBuildEntryMetadata(
              pageKey,
              captureId,
              screenshot,
              byteLength,
              resolved,
              operationTime
            )
        );
      }

      const byteLength = screenshot.content.blob.size;
      if (byteLength > resolved.maxContentBytes || !blobStore || !runBlobMutation) {
        return {
          status: 'skipped',
          reason: 'content-too-large',
          byteLength,
          maxContentBytes: resolved.maxContentBytes
        };
      }

      const entry = tryBuildEntryMetadata(
        pageKey,
        captureId,
        screenshot,
        byteLength,
        resolved,
        operationTime
      );
      if (entry === null) {
        return {
          status: 'skipped',
          reason: 'serialize-failed',
          error: VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED
        };
      }
      const ref = buildVideoScreenshotCacheRef(entry);
      if (protectedKeys?.has(entry.key))
        return {
          status: 'skipped',
          reason: 'serialize-failed',
          error: VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED
        };

      await runBlobMutation(async () => {
        const removedKeys = await blobStore.save(
          {
            ...entry,
            blob: screenshot.content.blob
          } satisfies VideoScreenshotCacheBlobEntry,
          {
            now: operationTime,
            protectedKeys,
            maxGlobalEntries: resolved.maxGlobalEntries,
            maxPageEntries: resolved.maxPageEntries,
            applyLimits: true
          }
        );

        if (removedKeys.includes(entry.key)) throw new Error(VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED);
        await removeLegacyVideoScreenshotCacheKeys(legacyArea, removedKeys);
      });

      return { status: 'saved', ref };
    },

    async load(ref) {
      const normalizedRef = normalizeVideoScreenshotCacheRef(ref);
      if (normalizedRef === null) {
        return null;
      }

      const operationTime = resolved.now();
      if (blobStore) {
        const blobEntry = await blobStore.get(normalizedRef.key);
        if (
          blobEntry &&
          (blobEntry.expiresAt > operationTime || protectedKeys?.has(blobEntry.key)) &&
          matchesVideoScreenshotCacheRef(blobEntry, normalizedRef)
        ) {
          return toScreenshot(blobEntry, blobEntry.blob);
        }
        if (blobEntry) {
          if (blobEntry.expiresAt <= operationTime && !protectedKeys?.has(blobEntry.key))
            await blobStore.deleteMatching([buildVideoScreenshotCacheRef(blobEntry)]);
          return null;
        }
      }

      const legacyLoaded = await loadLegacyVideoScreenshotCacheEntry(
        legacyArea,
        normalizedRef,
        operationTime,
        protectedKeys?.has(normalizedRef.key)
      );
      if (!legacyLoaded) {
        return null;
      }

      if (blobStore) {
        try {
          await blobStore.put(
            {
              ...legacyLoaded.entry,
              blob: legacyLoaded.blob
            } satisfies VideoScreenshotCacheBlobEntry,
            true
          );
          await removeLegacyVideoScreenshotCacheKeys(
            legacyArea,
            [normalizedRef.key],
            [normalizedRef]
          );
        } catch {
          // Best-effort migration. A valid legacy load still returns the screenshot.
        }
      }

      return toScreenshot(legacyLoaded.entry, legacyLoaded.blob);
    },

    remove: (ref) => removeMany([ref]),
    removeMany,

    async pruneExpired() {
      await prune(false);
    },

    async pruneToLimits() {
      await prune(true);
    }
  };
}
