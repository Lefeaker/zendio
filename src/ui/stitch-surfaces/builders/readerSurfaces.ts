import type { NodeSchema, ReaderSurfaceHighlight, RuntimeSessionLabels } from '@ui/stitch-runtime';
import { sessionItemCard } from './surfaceSessionItems';

export function readerHighlightItem(
  highlight: ReaderSurfaceHighlight,
  labels: RuntimeSessionLabels
): NodeSchema {
  return sessionItemCard({
    kind: 'highlight',
    id: highlight.id,
    index: highlight.index,
    selection: highlight.editing ? highlight.fullText : highlight.excerpt,
    value: highlight.draft ?? highlight.comment ?? highlight.commentPreview ?? '',
    placeholder: labels.notePlaceholder,
    deleteLabel: labels.deleteLabel
  });
}
