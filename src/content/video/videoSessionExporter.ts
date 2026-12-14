import { formatDateTime } from '../clipper/utils/datetime';
import { videoBody, expandFrames, sortForExport } from './videoNotebookBody';
import { notebookBody } from '../shared/panels/notebookDocument';
import { generateYamlFrontMatter } from '../../shared/utils/yamlGenerator';
import type { VideoCapture, VideoFragmentCapture, VideoTimestampCapture } from './types';
import type { VideoSessionMessages } from './sessionMessages';
import type { VideoPlatform } from './utils';
import type { IVideoRepository, VideoClipData } from '../../shared/repositories/IVideoRepository';
import type { ClipResult } from '../../shared/repositories/IClipRepository';
import type { ExportDestinationMetadata } from '../../shared/exportDestination';
import type { ClipAttachment } from '../../shared/types';
import { isMessageWithinTransportBudget } from '../../shared/attachments/clipPayloadBudget';
import {
  serializeVideoScreenshotAttachments,
  assertVideoExportCapacity
} from './videoScreenshotExportAttachments';
import type { ClipAttachmentProgress } from '../../shared/types/clipResult';

export interface ExportPayloadMeta {
  url: string;
  domain: string;
  platform: VideoPlatform;
  captureCount: number;
  timestampCount: number;
  fragmentCount: number;
  storageKey?: string;
  attachments?: ClipAttachment[];
  exportDestination?: ExportDestinationMetadata;
}

export interface ExportPayload {
  markdown: string;
  title: string;
  type: string;
  meta: ExportPayloadMeta;
}

export interface BuildPayloadContext {
  notebookFootnotes?: string[];
  notebook?: string;
  notebookBase?: string | undefined;
  onPrepared?: (payload: VideoClipData) => void | Promise<void>;
  attachmentProgress?: ClipAttachmentProgress;
  operationId?: string;
  exportStartedAt?: number;
  captures: VideoCapture[];
  videoTitle: string;
  canonicalUrl: string;
  videoUrl: string;
  platform: VideoPlatform;
  messages: VideoSessionMessages;
  storageKey: string | null;
  exportDestination?: ExportDestinationMetadata;
}

/** Freeze mutable capture metadata; Blob bytes are immutable and need not be duplicated. */
export function snapshotVideoExportCaptures(captures: VideoCapture[]): VideoCapture[] {
  return captures.map(
    (capture): VideoCapture =>
      capture.kind === 'timestamp'
        ? {
            ...capture,
            ...(capture.screenshot ? { screenshot: { ...capture.screenshot } } : {}),
            ...(capture.screenshotRef ? { screenshotRef: { ...capture.screenshotRef } } : {})
          }
        : { ...capture }
  );
}

export class VideoSessionExporter {
  constructor(private readonly videoRepository: IVideoRepository) {}

  async buildPayload(ctx: BuildPayloadContext): Promise<ExportPayload> {
    const sorted = sortForExport(snapshotVideoExportCaptures(ctx.captures));
    const timestampCaptures = sorted.filter(
      (capture): capture is VideoTimestampCapture => capture.kind === 'timestamp'
    );
    const fragmentCaptures = sorted.filter(
      (capture): capture is VideoFragmentCapture => capture.kind === 'fragment'
    );
    const defaultTitle =
      ctx.platform === 'youtube'
        ? 'YouTube Video'
        : ctx.platform === 'bilibili'
          ? 'Bilibili Video'
          : 'Video Capture';
    const title = ctx.videoTitle || defaultTitle;
    const pageUrl = ctx.canonicalUrl || ctx.videoUrl || '';
    const clippedAt = formatDateTime(new Date(ctx.exportStartedAt ?? Date.now()));
    const domain = pageUrl ? this.deriveDomain(pageUrl) : '';
    const platformLabel = ctx.platform === 'unknown' ? 'video' : ctx.platform;

    const normalizedDomain = domain || undefined;
    const frontMatter = generateYamlFrontMatter(
      'video',
      {
        type: 'video',
        title,
        ...(pageUrl ? { url: pageUrl } : {}),
        clipped_at: clippedAt,
        platform: platformLabel,
        capture_count: sorted.length,
        timestamp_count: timestampCaptures.length,
        fragment_count: fragmentCaptures.length,
        tags: ['clipping', 'video'],
        ...(normalizedDomain !== undefined && { domain: normalizedDomain })
      },
      {
        ...(normalizedDomain !== undefined && { domain: normalizedDomain })
      }
    );

    const source = videoBody(sorted, ctx.messages, pageUrl, title);
    const { body, requestedScreenshotCaptures } = expandFrames(
      notebookBody(
        source,
        ctx,
        fragmentCaptures.map((c) => c.id)
      ),
      timestampCaptures
    );
    const markdown = body ? `${frontMatter}\n\n${body}\n` : `${frontMatter}\n\n`;

    const payload: ExportPayload = {
      markdown,
      title,
      type: 'video',
      meta: {
        url: pageUrl,
        domain,
        platform: ctx.platform,
        captureCount: sorted.length,
        timestampCount: timestampCaptures.length,
        fragmentCount: fragmentCaptures.length,
        ...(ctx.storageKey ? { storageKey: ctx.storageKey } : {}),
        ...(ctx.exportDestination ? { exportDestination: ctx.exportDestination } : {})
      }
    };
    let images: ClipAttachment[] = [];
    if (ctx.notebook) {
      const { collectNotebookImages } = await import('../shared/panels/notebookImages');
      images = await collectNotebookImages(body, 'video');
    }
    const attachments = await serializeVideoScreenshotAttachments(
      requestedScreenshotCaptures,
      payload,
      images
    );
    if (attachments.length) payload.meta.attachments = attachments;
    return payload;
  }

  async export(ctx: BuildPayloadContext): Promise<ClipResult> {
    const payload = await this.buildPayload(ctx);
    const clipData: VideoClipData = {
      content: payload.markdown,
      title: payload.title,
      url: payload.meta.url || ctx.canonicalUrl || ctx.videoUrl || '',
      videoUrl: ctx.videoUrl ?? '',
      timestamp: ctx.exportStartedAt ?? Date.now(),
      ...(ctx.operationId ? { operationId: ctx.operationId } : {}),
      ...(ctx.exportStartedAt !== undefined ? { exportStartedAt: ctx.exportStartedAt } : {}),
      timestampCount: payload.meta.timestampCount,
      platform: this.mapPlatform(ctx.platform),
      ...(payload.meta.attachments ? { attachments: payload.meta.attachments } : {}),
      ...(ctx.exportDestination ? { exportDestination: ctx.exportDestination } : {})
    };
    const dispatch = this.prepareDispatch(clipData, ctx.attachmentProgress);
    await ctx.onPrepared?.(clipData);
    return this.videoRepository.sendVideoClip(dispatch);
  }

  async sendPrepared(
    payload: VideoClipData,
    attachmentProgress?: ClipAttachmentProgress
  ): Promise<ClipResult> {
    return this.videoRepository.sendVideoClip(this.prepareDispatch(payload, attachmentProgress));
  }

  private prepareDispatch(
    payload: VideoClipData,
    attachmentProgress?: ClipAttachmentProgress
  ): VideoClipData {
    const data = { ...payload, ...(attachmentProgress ? { attachmentProgress } : {}) };
    assertVideoExportCapacity(isMessageWithinTransportBudget({ type: 'videoClip', data }));
    return data;
  }

  private mapPlatform(platform: VideoPlatform): 'youtube' | 'bilibili' | 'other' {
    if (platform === 'youtube') {
      return 'youtube';
    }
    if (platform === 'bilibili') {
      return 'bilibili';
    }
    return 'other';
  }

  private deriveDomain(url: string): string {
    try {
      const hostname = new URL(url).hostname;
      return hostname.startsWith('www.') ? hostname.slice(4) : hostname;
    } catch {
      return '';
    }
  }
}
