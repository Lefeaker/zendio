/* @vitest-environment node */

import { describe, expect, it } from 'vitest';
import { createVideoScreenshotCacheStorageKey } from '../../../../src/shared/videoScreenshotCache/types';
import {
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_DB_NAME,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_DB_VERSION,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_EXPIRES_AT_INDEX_NAME,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_MAINTENANCE_ID,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_METADATA_OBJECT_STORE_NAME,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_METADATA_SCHEMA_VERSION,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_OBJECT_STORE_NAME,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_PAGE_CAPTURE_INDEX_NAME,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_PAGE_KEY_INDEX_NAME,
  VIDEO_SCREENSHOT_CACHE_BLOB_STORE_UPDATED_AT_INDEX_NAME,
  normalizeVideoScreenshotCacheBlobEntry,
  normalizeVideoScreenshotCacheBlobMetadata,
  pruneVideoScreenshotCacheBlobMetadataEntries,
  type VideoScreenshotCacheBlobEntry,
  type VideoScreenshotCacheBlobMetadata
} from '../../../../src/shared/videoScreenshotCache/store';

const BASE_TIME = 2_000_000_000_000;
const BLOB_BYTES = new Uint8Array([0, 255, 1, 128, 127, 13, 10, 66]);

function createMetadata(
  overrides: Partial<VideoScreenshotCacheBlobMetadata> = {}
): VideoScreenshotCacheBlobMetadata {
  const pageKey = overrides.pageKey ?? 'page-a';
  const captureId = overrides.captureId ?? 'capture-a';
  const id = overrides.id ?? 'shot-a';
  const capturedAt = overrides.capturedAt ?? BASE_TIME;
  const createdAt = overrides.createdAt ?? capturedAt + 10;
  const updatedAt = overrides.updatedAt ?? createdAt + 10;
  const expiresAt = overrides.expiresAt ?? updatedAt + 10_000;
  const byteLength = overrides.byteLength ?? BLOB_BYTES.byteLength;

  return {
    schemaVersion: 1,
    key:
      overrides.key ??
      createVideoScreenshotCacheStorageKey({
        pageKey,
        captureId,
        screenshotId: id
      }),
    pageKey,
    captureId,
    id,
    fileName: overrides.fileName ?? `${id}.jpg`,
    mimeType: overrides.mimeType ?? 'image/jpeg',
    byteLength,
    capturedAt,
    createdAt,
    updatedAt,
    expiresAt
  };
}

function createEntry(
  overrides: Partial<VideoScreenshotCacheBlobMetadata> = {},
  content: BlobPart = BLOB_BYTES
): VideoScreenshotCacheBlobEntry {
  const blob = new Blob([content], { type: 'image/jpeg' });
  return {
    ...createMetadata({ ...overrides, byteLength: blob.size }),
    blob
  };
}

describe('videoScreenshotCacheStore', () => {
  it('exports the IndexedDB schema contract and normalizes valid blob entries', async () => {
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_DB_NAME).toBe('aiob-video-screenshot-cache');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_DB_VERSION).toBe(2);
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_OBJECT_STORE_NAME).toBe('entries');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_PAGE_KEY_INDEX_NAME).toBe('byPageKey');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_EXPIRES_AT_INDEX_NAME).toBe('byExpiresAt');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_UPDATED_AT_INDEX_NAME).toBe('byUpdatedAt');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_PAGE_CAPTURE_INDEX_NAME).toBe('byPageCapture');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_METADATA_OBJECT_STORE_NAME).toBe('metadata');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_MAINTENANCE_ID).toBe('maintenance');
    expect(VIDEO_SCREENSHOT_CACHE_BLOB_STORE_METADATA_SCHEMA_VERSION).toBe(2);

    const entry = createEntry();
    expect(normalizeVideoScreenshotCacheBlobMetadata(entry)).toEqual(createMetadata());

    const normalizedEntry = normalizeVideoScreenshotCacheBlobEntry(entry);
    expect(normalizedEntry).not.toBeNull();
    expect(normalizedEntry?.blob.type).toBe('image/jpeg');
    expect([...new Uint8Array(await (normalizedEntry?.blob ?? new Blob()).arrayBuffer())]).toEqual([
      ...BLOB_BYTES
    ]);
  });

  it('rejects corrupt blob rows when metadata or blob size is invalid', () => {
    const mismatchEntry = {
      ...createEntry(),
      byteLength: 99
    };
    expect(normalizeVideoScreenshotCacheBlobEntry(mismatchEntry)).toBeNull();

    expect(
      normalizeVideoScreenshotCacheBlobMetadata({
        ...createMetadata(),
        pageKey: 'https://example.com/video'
      })
    ).toBeNull();
  });

  it('keeps expired pins and stable page order when both limits cut through equal timestamps', () => {
    const row = (pageKey: string, id: string, pinned = false) =>
      createMetadata({
        pageKey,
        id,
        captureId: id,
        expiresAt: BASE_TIME + (pinned ? 25 : 100)
      });
    const a = row('page-a', 'first');
    const b = row('page-b', 'second');
    const aOverflow = row('page-a', 'third');
    const bPin = row('page-b', 'fourth', true);
    const aPin = row('page-a', 'fifth', true);
    const bOverflow = row('page-b', 'sixth');
    const entries = [a, b, aOverflow, bPin, aPin, bOverflow];
    const policy = {
      now: BASE_TIME + 25,
      maxGlobalEntries: 3,
      maxPageEntries: 2,
      applyLimits: true
    };
    const retained = pruneVideoScreenshotCacheBlobMetadataEntries(entries, {
      ...policy,
      protectedKeys: new Set([bPin.key, aPin.key])
    });
    expect(retained.entries).toEqual([aPin, bPin, a]);
    expect(retained.removedKeys).toEqual([aOverflow.key, bOverflow.key, b.key]);
    const released = pruneVideoScreenshotCacheBlobMetadataEntries(retained.entries, policy);
    expect(released.entries).toEqual([a]);
    expect(released.removedKeys).toEqual([aPin.key, bPin.key]);
  });

  it('prunes metadata with the same newest-first ordering as the storage cache index', () => {
    const newest = createMetadata({
      pageKey: 'page-a',
      captureId: 'capture-new',
      id: 'shot-new',
      capturedAt: BASE_TIME + 200,
      createdAt: BASE_TIME + 210,
      updatedAt: BASE_TIME + 220,
      expiresAt: BASE_TIME + 20_000
    });
    const pageOverflow = createMetadata({
      pageKey: 'page-a',
      captureId: 'capture-old',
      id: 'shot-old',
      capturedAt: BASE_TIME + 100,
      createdAt: BASE_TIME + 110,
      updatedAt: BASE_TIME + 120,
      expiresAt: BASE_TIME + 20_000
    });
    const globalKeep = createMetadata({
      pageKey: 'page-b',
      captureId: 'capture-b',
      id: 'shot-b',
      capturedAt: BASE_TIME + 180,
      createdAt: BASE_TIME + 190,
      updatedAt: BASE_TIME + 200,
      expiresAt: BASE_TIME + 20_000
    });
    const expired = createMetadata({
      pageKey: 'page-c',
      captureId: 'capture-expired',
      id: 'shot-expired',
      capturedAt: BASE_TIME + 50,
      createdAt: BASE_TIME + 60,
      updatedAt: BASE_TIME + 70,
      expiresAt: BASE_TIME + 75
    });

    const pruned = pruneVideoScreenshotCacheBlobMetadataEntries(
      [pageOverflow, expired, newest, globalKeep],
      {
        now: BASE_TIME + 100,
        maxGlobalEntries: 2,
        maxPageEntries: 1,
        applyLimits: true
      }
    );

    expect(pruned.entries.map((entry) => entry.key)).toEqual([newest.key, globalKeep.key]);
    expect(new Set(pruned.removedKeys)).toEqual(new Set([expired.key, pageOverflow.key]));
    expect(pruned.dirty).toBe(true);
  });
});
