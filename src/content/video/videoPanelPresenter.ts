import { formatPanelTime } from './videoTimeMath';
import { timestampParts, unavailableScreenshotPart } from './platforms/bilibiliParts';
import { timestampScreenshotState } from './screenshotIntent';
import type { VideoPanelCapture, VideoPanelTexts } from './application/videoPanelModel';
import type { VideoSessionView } from './application/videoSessionView';
import type { VideoFragmentCapture, VideoTimestampCapture } from './types';
import { BasePanelPresenter } from '../shared/panels/basePanelPresenter';

interface RenderOptions {
  currentPart?: number | undefined;
  timestamps: VideoTimestampCapture[];
  fragments: VideoFragmentCapture[];
  commentDrafts?: Record<string, string>;
}

export class VideoPanelPresenter extends BasePanelPresenter<VideoSessionView> {
  constructor(view: VideoSessionView) {
    super(view);
  }

  updateTexts(texts: VideoPanelTexts): void {
    this.view.updateTexts(texts);
  }

  render({ timestamps, fragments, commentDrafts, currentPart }: RenderOptions): number {
    const items: VideoPanelCapture[] = [];

    const parts = timestampParts(timestamps, currentPart);
    for (const [index, capture] of timestamps.entries()) {
      const draft = commentDrafts?.[capture.id];
      const part = parts[index];
      const screenshotState = timestampScreenshotState(capture, currentPart);
      const requiredPart = unavailableScreenshotPart(capture, currentPart);
      items.push({
        id: capture.id,
        index: items.length + 1,
        kind: 'timestamp',
        ...(part !== undefined ? { part } : {}),
        timeLabel: formatPanelTime(capture.timeSec),
        timeSeconds: capture.timeSec,
        shareUrl: capture.url,
        hasScreenshot: screenshotState === 'on',
        screenshotState,
        ...(requiredPart ? { screenshotRequiresPart: requiredPart } : {}),
        comment: capture.comment,
        commentPreview: this.buildCommentPreview(capture.comment),
        ...(draft !== undefined ? { draft } : {})
      });
    }

    fragments.forEach((capture, fragmentIndex) => {
      const draft = commentDrafts?.[capture.id];
      items.push({
        id: capture.id,
        index: fragmentIndex + 1,
        kind: 'fragment',
        fragmentLabel: this.buildFragmentLabel(capture.selectedText),
        fragmentUrl: capture.fragmentUrl,
        comment: capture.comment,
        commentPreview: this.buildCommentPreview(capture.comment),
        selectionPreview: capture.selectedText,
        ...(draft !== undefined ? { draft } : {})
      });
    });

    this.view.updateCount(items.length);
    if (currentPart || parts.some(Boolean)) this.view.setCaptures(items, currentPart ?? 1);
    else this.view.setCaptures(items);
    return items.length;
  }

  private buildFragmentLabel(text: string, limit = 80): string {
    const normalized = this.normalizeText(text);
    if (!normalized) {
      return '[empty]';
    }
    if (normalized.length <= limit) {
      return normalized;
    }
    return `${normalized.slice(0, limit - 3)}...`;
  }
}
