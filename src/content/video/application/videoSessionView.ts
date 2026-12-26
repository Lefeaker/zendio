import type { VideoPanelCallbacks, VideoPanelCapture, VideoPanelTexts } from './videoPanelModel';
import type { ExportDestinationSurfacePreview } from '@ui/stitch-runtime';

export interface VideoSessionView {
  updateCount(count: number): void;
  setCaptures(captures: VideoPanelCapture[], currentPart?: number): void;
  updateDestination?(destination: ExportDestinationSurfacePreview | undefined): void;
  updateHint(message: string): void;
  updateTexts(texts: VideoPanelTexts): void;
  beginEditingCapture(captureId: string, comment: string): void;
  stopEditing(captureId?: string): void;
  snapshotCommentDrafts?(): Record<string, string>;
  hydrateCommentDrafts?(drafts: Record<string, string>): void;
  collapse?(): void;
  expand?(): void;
  destroy(): void;
}

export interface VideoSessionViewOptions {
  initialCollapsed?: boolean;
  initialDestination?: ExportDestinationSurfacePreview;
}

export interface VideoSessionViewFactory {
  createView(
    callbacks: VideoPanelCallbacks,
    texts: VideoPanelTexts,
    options?: VideoSessionViewOptions
  ): VideoSessionView;
}
