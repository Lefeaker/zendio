import type { VideoCaptureScreenshot, VideoScreenshotCacheRef } from './types';

export interface VideoScreenshotCacheRepositoryOptions {
  ttlMs?: number;
  maxGlobalEntries?: number;
  maxPageEntries?: number;
  maxContentBytes?: number;
  now?: () => number;
}

export interface VideoScreenshotCacheSaveInput {
  pageKey: string;
  captureId: string;
  screenshot: VideoCaptureScreenshot;
}

export type VideoScreenshotCacheSaveResult =
  | { status: 'saved'; ref: VideoScreenshotCacheRef }
  | { status: 'skipped'; reason: 'missing-blob-content' }
  | { status: 'skipped'; reason: 'invalid-metadata'; field: 'pageKey' }
  | {
      status: 'skipped';
      reason: 'content-too-large';
      byteLength: number;
      maxContentBytes: number;
    }
  | { status: 'skipped'; reason: 'serialize-failed'; error: string };

export interface VideoScreenshotCacheRepository {
  readonly requiresReload?: boolean;
  save(input: VideoScreenshotCacheSaveInput): Promise<VideoScreenshotCacheSaveResult>;
  load(ref: VideoScreenshotCacheRef): Promise<VideoCaptureScreenshot | null>;
  remove(ref: VideoScreenshotCacheRef): Promise<void>;
  removeMany(refs: readonly VideoScreenshotCacheRef[]): Promise<void>;
  pruneExpired(): Promise<void>;
  pruneToLimits(): Promise<void>;
}
