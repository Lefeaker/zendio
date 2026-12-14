import type { ResourceSchema } from '@ui/stitch-runtime';
import { readerHighlightItem } from '../builders/readerSurfaces';
import { sessionView } from '../builders/sessionView';

const schema: ResourceSchema = {
  openMode: 'modal',
  createView(ctx) {
    const surface = ctx.appData.reader;
    const t = ctx.t;
    const labels = {
      ...surface.labels,
      title: t?.('readerPanelTitle', surface.labels.title) ?? surface.labels.title,
      subtitle: t?.('readerPanelStatus', surface.labels.subtitle) ?? surface.labels.subtitle,
      notePlaceholder:
        t?.('readerHighlightEditPlaceholder', surface.labels.notePlaceholder) ??
        surface.labels.notePlaceholder,
      saveLabel:
        t?.('readerHighlightSaveLabel', surface.labels.saveLabel) ?? surface.labels.saveLabel,
      deleteLabel:
        t?.('readerHighlightDeleteLabel', surface.labels.deleteLabel) ?? surface.labels.deleteLabel
    };
    return sessionView(
      ctx,
      'reader',
      labels,
      surface.highlights.map((highlight) => readerHighlightItem(highlight, labels))
    );
  }
};

export default schema;
