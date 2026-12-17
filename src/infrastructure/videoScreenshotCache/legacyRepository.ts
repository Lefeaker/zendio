import type { VideoScreenshotCacheSaveResult } from '../../shared/videoScreenshotCache/contracts';
import {
  isValidSerializedClipAttachmentBinaryContent,
  serializeBlobAttachmentContent,
  serializedAttachmentContentToBlob
} from '../../shared/attachments/clipAttachmentBinary';
import type { StorageAreaService } from '../../platform/interfaces/storage';
import type { VideoCaptureScreenshot } from '../../shared/videoScreenshotCache/types';
import { runSerializedVideoScreenshotCacheIndexMutation } from './indexMutationQueue';
import {
  buildVideoScreenshotCacheRef,
  matchesVideoScreenshotCacheRef,
  pruneVideoScreenshotCacheIndexEntries
} from '../../shared/videoScreenshotCache/policy';
import {
  VIDEO_SCREENSHOT_CACHE_INDEX_KEY,
  createVideoScreenshotCacheIndex,
  normalizeVideoScreenshotCacheEntry,
  normalizeVideoScreenshotCacheIndex,
  type VideoScreenshotCacheEntry,
  type VideoScreenshotCacheIndexEntry,
  type VideoScreenshotCacheRef
} from '../../shared/videoScreenshotCache/types';

const VIDEO_SCREENSHOT_CACHE_SERIALIZE_FAILED = 'VIDEO_SCREENSHOT_CACHE_SERIALIZE_FAILED';
const VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED = 'VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED';

export interface VideoScreenshotCacheLegacyRepositoryOptions {
  ttlMs: number;
  maxGlobalEntries: number;
  maxPageEntries: number;
  maxContentBytes: number;
  now: () => number;
}

export interface VideoScreenshotCacheLegacyLoadResult {
  entry: VideoScreenshotCacheEntry;
  blob: Blob;
}

export type VideoScreenshotCacheBlobSaveInput = {
  pageKey: string;
  captureId: string;
  screenshot: VideoCaptureScreenshot & {
    content: Extract<NonNullable<VideoCaptureScreenshot['content']>, { kind: 'blob' }>;
  };
};

export async function removeLegacyVideoScreenshotCacheKeys(
  area: StorageAreaService | undefined,
  keys: Iterable<string>,
  refs?: readonly VideoScreenshotCacheRef[]
): Promise<void> {
  if (!area) {
    return;
  }
  const keySet = new Set([...keys].filter((key) => typeof key === 'string' && key.length > 0));
  if (keySet.size === 0) {
    return;
  }

  await runSerializedVideoScreenshotCacheIndexMutation(area, async () => {
    const indexState = await readVideoScreenshotCacheIndexState(area);
    if (refs) {
      const rows = await area.getMany([...keySet]);
      for (const key of keySet) {
        const entry = normalizeVideoScreenshotCacheEntry(rows[key]);
        if (entry && !refs.some((ref) => matchesVideoScreenshotCacheRef(entry, ref)))
          keySet.delete(key);
      }
      if (!keySet.size) return;
    }
    const nextEntries = indexState.entries.filter((entry) => !keySet.has(entry.key));
    await persistVideoScreenshotCacheIndex(
      area,
      nextEntries,
      [...keySet],
      indexState.dirty || nextEntries.length !== indexState.entries.length
    );
  });
}

export async function pruneLegacyVideoScreenshotCache(
  area: StorageAreaService,
  options: VideoScreenshotCacheLegacyRepositoryOptions,
  applyLimits: boolean
): Promise<void> {
  await runSerializedVideoScreenshotCacheIndexMutation(area, async () => {
    const indexState = await readVideoScreenshotCacheIndexState(area);
    const nextState = pruneLegacyEntries(indexState.entries, options, applyLimits);
    if (!indexState.dirty && !nextState.dirty && nextState.removedKeys.length === 0) {
      return;
    }
    await persistVideoScreenshotCacheIndex(area, nextState.entries, nextState.removedKeys, true);
  });
}

export async function loadLegacyVideoScreenshotCacheEntry(
  area: StorageAreaService | undefined,
  ref: VideoScreenshotCacheRef,
  operationTime: number,
  protectedRef = false
): Promise<VideoScreenshotCacheLegacyLoadResult | null> {
  if (!area) {
    return null;
  }

  const entry = normalizeVideoScreenshotCacheEntry(await area.get(ref.key));
  if (
    entry === null ||
    (!protectedRef && entry.expiresAt <= operationTime) ||
    !isValidSerializedClipAttachmentBinaryContent(entry.content)
  ) {
    if (!protectedRef) await removeLegacyVideoScreenshotCacheKeys(area, [ref.key], [ref]);
    return null;
  }

  if (!matchesVideoScreenshotCacheRef(entry, ref)) return null;
  return {
    entry,
    blob: serializedAttachmentContentToBlob(
      { kind: 'base64', binary: entry.content },
      entry.mimeType
    )
  };
}

export async function saveLegacyVideoScreenshotCacheEntry(
  area: StorageAreaService,
  input: VideoScreenshotCacheBlobSaveInput,
  options: VideoScreenshotCacheLegacyRepositoryOptions,
  operationTime: number,
  buildEntryMetadata: (byteLength: number) => VideoScreenshotCacheIndexEntry | null
): Promise<VideoScreenshotCacheSaveResult> {
  if (input.screenshot.content.byteLength > options.maxContentBytes) {
    return {
      status: 'skipped',
      reason: 'content-too-large',
      byteLength: input.screenshot.content.byteLength,
      maxContentBytes: options.maxContentBytes
    };
  }

  let serializedContent;
  try {
    serializedContent = await serializeBlobAttachmentContent(input.screenshot.content.blob);
  } catch {
    return {
      status: 'skipped',
      reason: 'serialize-failed',
      error: VIDEO_SCREENSHOT_CACHE_SERIALIZE_FAILED
    };
  }

  if (serializedContent.byteLength > options.maxContentBytes) {
    return {
      status: 'skipped',
      reason: 'content-too-large',
      byteLength: serializedContent.byteLength,
      maxContentBytes: options.maxContentBytes
    };
  }

  const metadata = buildEntryMetadata(serializedContent.byteLength);
  const entry =
    metadata === null
      ? null
      : normalizeVideoScreenshotCacheEntry({
          ...metadata,
          content: serializedContent
        });
  if (entry === null) {
    return {
      status: 'skipped',
      reason: 'serialize-failed',
      error: VIDEO_SCREENSHOT_CACHE_ENTRY_REJECTED
    };
  }

  const ref = buildVideoScreenshotCacheRef(entry);
  await runSerializedVideoScreenshotCacheIndexMutation(area, async () => {
    const indexState = await readVideoScreenshotCacheIndexState(area);
    const replacedKeys = indexState.entries
      .filter(
        (currentEntry) =>
          currentEntry.key !== entry.key &&
          currentEntry.pageKey === entry.pageKey &&
          currentEntry.captureId === entry.captureId
      )
      .map((currentEntry) => currentEntry.key);
    const nextState = pruneLegacyEntries(
      [
        entry,
        ...indexState.entries.filter(
          (currentEntry) =>
            currentEntry.key !== entry.key &&
            !(currentEntry.pageKey === entry.pageKey && currentEntry.captureId === entry.captureId)
        )
      ],
      options,
      true,
      operationTime
    );

    await area.setMany({
      [entry.key]: entry,
      [VIDEO_SCREENSHOT_CACHE_INDEX_KEY]: createVideoScreenshotCacheIndex(nextState.entries)
    });

    const removedKeys = Array.from(
      new Set([...replacedKeys, ...nextState.removedKeys.filter((key) => key !== entry.key)])
    );
    if (removedKeys.length > 0) {
      await area.remove(removedKeys);
    }
  });

  return { status: 'saved', ref };
}

function pruneLegacyEntries(
  entries: readonly VideoScreenshotCacheIndexEntry[],
  options: VideoScreenshotCacheLegacyRepositoryOptions,
  applyLimits: boolean,
  now = options.now()
) {
  return pruneVideoScreenshotCacheIndexEntries(entries, {
    now,
    maxGlobalEntries: options.maxGlobalEntries,
    maxPageEntries: options.maxPageEntries,
    applyLimits
  });
}

interface VideoScreenshotCacheIndexState {
  entries: VideoScreenshotCacheIndexEntry[];
  dirty: boolean;
}

async function readVideoScreenshotCacheIndexState(
  area: Pick<StorageAreaService, 'get'>
): Promise<VideoScreenshotCacheIndexState> {
  const raw = await area.get(VIDEO_SCREENSHOT_CACHE_INDEX_KEY);
  if (raw === undefined) {
    return { entries: [], dirty: false };
  }
  const parsed = normalizeVideoScreenshotCacheIndex(raw);
  if (parsed === null) {
    return { entries: [], dirty: true };
  }
  return { entries: parsed.entries, dirty: false };
}

async function persistVideoScreenshotCacheIndex(
  area: Pick<StorageAreaService, 'set' | 'remove'>,
  entries: VideoScreenshotCacheIndexEntry[],
  removedKeys: readonly string[],
  dirty: boolean
): Promise<void> {
  const uniqueRemovedKeys = Array.from(new Set(removedKeys));
  if (uniqueRemovedKeys.length > 0) {
    await area.remove(uniqueRemovedKeys);
  }
  if (dirty || uniqueRemovedKeys.length > 0) {
    await area.set(VIDEO_SCREENSHOT_CACHE_INDEX_KEY, createVideoScreenshotCacheIndex(entries));
  }
}
