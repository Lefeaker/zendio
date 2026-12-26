import type { ResourceSchema } from '@ui/stitch-runtime';
import { videoAddCaptureItem, videoCaptureItem } from '../builders/videoSurfaces';
import { sessionView } from '../builders/sessionView';
import { surfaceMessage } from '../builders/surfaceMessage';

const schema: ResourceSchema = {
  openMode: 'modal',
  createView(ctx) {
    const surface = ctx.appData.video;
    const t = ctx.t;
    const notePlaceholder =
      t?.('videoCaptureEditPlaceholder', surface.labels.notePlaceholder) ??
      surface.labels.notePlaceholder;
    const title = t?.('videoPanelTitle', surface.labels.title) ?? surface.labels.title;
    const labels = {
      ...surface.labels,
      title: surface.currentPart ? `P${surface.currentPart} · ${title}` : title,
      subtitle: t?.('videoPanelStatus', surface.labels.subtitle) ?? surface.labels.subtitle,
      notePlaceholder,
      fragmentNotePlaceholder:
        t?.(
          'readerHighlightEditPlaceholder',
          surface.labels.fragmentNotePlaceholder ?? surface.labels.notePlaceholder
        ) ??
        surface.labels.fragmentNotePlaceholder ??
        surface.labels.notePlaceholder,
      deleteLabel:
        t?.('videoCaptureDeleteLabel', surface.labels.deleteLabel) ?? surface.labels.deleteLabel,
      addLabel: t?.('videoPanelAdd', surface.labels.addLabel) ?? surface.labels.addLabel,
      emptyCapturePlaceholder:
        t?.('videoCaptureEditPlaceholder', surface.labels.emptyCapturePlaceholder) ??
        surface.labels.emptyCapturePlaceholder
    };
    const screenshotLabels = {
      capture: surfaceMessage(t, 'schemaRuntimeVideoCaptureScreenshotLabel'),
      remove: surfaceMessage(t, 'schemaRuntimeVideoRemoveScreenshotLabel')
    };
    return sessionView(ctx, 'video', labels, [
      ...surface.captures.map((capture) => videoCaptureItem(capture, labels, screenshotLabels)),
      videoAddCaptureItem(labels.addLabel, labels.emptyCapturePlaceholder)
    ]);
  }
};

export default schema;
