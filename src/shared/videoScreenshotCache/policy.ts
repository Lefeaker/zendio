import {
  normalizeVideoScreenshotCacheIndexEntry,
  normalizeVideoScreenshotCacheRef,
  type VideoScreenshotCacheRef
} from './types';
import type { VideoScreenshotCacheIndexEntry } from './types';

export interface VideoScreenshotCachePruneOptions {
  now: number;
  maxGlobalEntries: number;
  maxPageEntries: number;
  applyLimits: boolean;
  protectedKeys?: ReadonlySet<string> | undefined;
}

export interface VideoScreenshotCachePruneResult {
  entries: VideoScreenshotCacheIndexEntry[];
  removedKeys: string[];
  dirty: boolean;
}

export function sortVideoScreenshotCacheEntriesNewestFirst(
  entries: readonly VideoScreenshotCacheIndexEntry[]
): VideoScreenshotCacheIndexEntry[] {
  return [...entries].sort((left, right) => {
    if (right.updatedAt !== left.updatedAt) {
      return right.updatedAt - left.updatedAt;
    }
    if (right.createdAt !== left.createdAt) {
      return right.createdAt - left.createdAt;
    }
    return right.capturedAt - left.capturedAt;
  });
}

export function pruneVideoScreenshotCacheIndexEntries(
  entries: readonly VideoScreenshotCacheIndexEntry[],
  options: VideoScreenshotCachePruneOptions
): VideoScreenshotCachePruneResult {
  const newestFirst = sortVideoScreenshotCacheEntriesNewestFirst(entries);
  const uniqueEntries: VideoScreenshotCacheIndexEntry[] = [];
  const seenKeys = new Set<string>();

  for (const entry of newestFirst) {
    if (seenKeys.has(entry.key)) {
      continue;
    }
    seenKeys.add(entry.key);
    uniqueEntries.push(entry);
  }

  const removedKeys: string[] = [];
  let retained = uniqueEntries.filter((entry) => {
    if (entry.expiresAt <= options.now && !options.protectedKeys?.has(entry.key)) {
      removedKeys.push(entry.key);
      return false;
    }
    return true;
  });

  if (options.applyLimits) {
    const pruneGroup = (group: VideoScreenshotCacheIndexEntry[], max: number) => {
      const pinned = group.filter((entry) => options.protectedKeys?.has(entry.key));
      const others = group.filter((entry) => !options.protectedKeys?.has(entry.key));
      const available = Math.max(0, max - pinned.length);
      removedKeys.push(...others.slice(available).map((entry) => entry.key));
      return pinned.concat(others.slice(0, available));
    };
    const perPageRetained: VideoScreenshotCacheIndexEntry[] = [];
    const groupedByPage = new Map<string, VideoScreenshotCacheIndexEntry[]>();

    for (const entry of retained) {
      const pageEntries = groupedByPage.get(entry.pageKey);
      if (pageEntries) {
        pageEntries.push(entry);
      } else {
        groupedByPage.set(entry.pageKey, [entry]);
      }
    }

    for (const pageEntries of groupedByPage.values()) {
      const sorted = sortVideoScreenshotCacheEntriesNewestFirst(pageEntries);
      perPageRetained.push(...pruneGroup(sorted, options.maxPageEntries));
    }
    retained = pruneGroup(
      sortVideoScreenshotCacheEntriesNewestFirst(perPageRetained),
      options.maxGlobalEntries
    );
  }

  const finalEntries = sortVideoScreenshotCacheEntriesNewestFirst(retained);
  const originalKeys = entries.map((entry) => entry.key);
  const finalKeys = finalEntries.map((entry) => entry.key);
  const dirty =
    removedKeys.length > 0 ||
    uniqueEntries.length !== entries.length ||
    originalKeys.length !== finalKeys.length ||
    originalKeys.some((key, index) => finalKeys[index] !== key);

  return {
    entries: finalEntries,
    removedKeys: Array.from(new Set(removedKeys)),
    dirty
  };
}

export function requireVideoScreenshotCacheIndexEntry(value: {
  schemaVersion: 1;
  key: string;
  pageKey: string;
  captureId: string;
  id: string;
  fileName: string;
  mimeType: 'image/jpeg';
  byteLength: number;
  capturedAt: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}): VideoScreenshotCacheIndexEntry {
  const entry = normalizeVideoScreenshotCacheIndexEntry(value);
  if (entry === null) {
    throw new Error('Invalid video screenshot cache index entry.');
  }
  return entry;
}

export function buildVideoScreenshotCacheRef(
  entry: VideoScreenshotCacheIndexEntry
): VideoScreenshotCacheRef {
  const ref = normalizeVideoScreenshotCacheRef(entry);
  if (ref === null) {
    throw new Error('Invalid video screenshot cache ref.');
  }
  return ref;
}

export function matchesVideoScreenshotCacheRef(
  entry: VideoScreenshotCacheIndexEntry,
  ref: VideoScreenshotCacheRef
): boolean {
  return (
    entry.schemaVersion === ref.schemaVersion &&
    entry.key === ref.key &&
    entry.pageKey === ref.pageKey &&
    entry.captureId === ref.captureId &&
    entry.id === ref.id &&
    entry.fileName === ref.fileName &&
    entry.mimeType === ref.mimeType &&
    entry.byteLength === ref.byteLength &&
    entry.capturedAt === ref.capturedAt &&
    entry.expiresAt === ref.expiresAt
  );
}
