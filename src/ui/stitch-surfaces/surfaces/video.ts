import type { NodeSchema, ResourceSchema } from '@ui/stitch-runtime';
import { videoAddCaptureItem, videoCaptureItem } from '../builders/videoSurfaces';
import { element } from '../builders/primitives';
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
    const labels = {
      ...surface.labels,
      title: t?.('videoPanelTitle', surface.labels.title) ?? surface.labels.title,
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
    const groups = new Map<number, NodeSchema[]>();
    const items: NodeSchema[] = [];
    // Show the playing part even before its first timestamp is recorded.
    if (surface.currentPart) groups.set(surface.currentPart, []);
    for (const capture of surface.captures) {
      const row = videoCaptureItem(capture, labels, screenshotLabels);
      if (capture.kind === 'timestamp' && capture.part !== undefined) {
        const group = groups.get(capture.part) ?? [];
        group.push(row);
        groups.set(capture.part, group);
      } else items.push(row);
    }
    const sections: NodeSchema[] = [];
    for (const [part, rows] of [...groups].sort(([a], [b]) => a - b)) {
      sections.push(
        element('h2', {
          className:
            part === surface.currentPart ? 'video-part-heading is-current' : 'video-part-heading',
          dataset: { videoPart: part },
          text: part ? `P${part}` : 'P?'
        }),
        ...rows
      );
    }
    return sessionView(ctx, 'video', labels, [
      ...sections,
      ...items,
      videoAddCaptureItem(labels.addLabel, labels.emptyCapturePlaceholder)
    ]);
  }
};

export default schema;
