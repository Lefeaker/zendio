import type { NodeSchema, VideoSurfaceCapture } from '@ui/stitch-runtime';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import { runtimeClassNames as classNames } from './classNames';
import { div, element } from './primitives';

export function sessionItemMarker(label: string, kind: 'index' | 'time' = 'index'): NodeSchema {
  return element(
    'div',
    { className: classNames.session.marker, dataset: { role: 'session-item-marker' } },
    [
      element('span', {
        className: kind === 'time' ? classNames.session.markerTime : classNames.session.markerIndex,
        text: label
      })
    ]
  );
}

export function videoTimestampMarker(
  capture: VideoSurfaceCapture,
  screenshotLabels: { capture: string; remove: string } = {
    capture: RUNTIME_SURFACE_FALLBACK_MESSAGES.schemaRuntimeVideoCaptureScreenshotLabel,
    remove: RUNTIME_SURFACE_FALLBACK_MESSAGES.schemaRuntimeVideoRemoveScreenshotLabel
  }
): NodeSchema {
  const screenshotState = capture.screenshotState ?? (capture.hasScreenshot ? 'on' : 'off');
  const hasScreenshotIntent = screenshotState !== 'off';
  const label = hasScreenshotIntent ? screenshotLabels.remove : screenshotLabels.capture;
  const required = capture.screenshotRequiresPart
    ? `${label} → P${capture.screenshotRequiresPart}`
    : undefined;
  return div([classNames.session.marker, 'video-timestamp-marker'].join(' '), [
    element('button', {
      className: ['video-screenshot-toggle', `is-${screenshotState}`].join(' '),
      type: 'button',
      ariaLabel: required ?? label,
      ...(required ? { disabled: true, title: required } : {}),
      ariaPressed: hasScreenshotIntent ? 'true' : 'false',
      dataset: {
        actionId: 'video:toggle-screenshot',
        captureId: capture.id,
        screenshotState
      },
      onClick: { id: 'video:toggle-screenshot' }
    }),
    element('span', {
      className: classNames.session.markerTime,
      text: capture.markerLabel ?? capture.summary
    })
  ]);
}

export function sessionItemCloseButton(
  label: string,
  actionId: 'reader:delete' | 'video:delete',
  dataset: Record<string, string>
): NodeSchema {
  return element('button', {
    className: classNames.session.itemCloseTrigger,
    type: 'button',
    text: '×',
    ariaLabel: label,
    dataset: { actionId, ...dataset },
    onClick: { id: actionId }
  });
}

interface SessionItemOptions {
  id: string;
  value: string;
  placeholder: string;
  deleteLabel: string;
}

type SessionItem = SessionItemOptions &
  (
    | { kind: 'highlight' | 'fragment'; index: number; selection: string }
    | { kind: 'timestamp'; marker: NodeSchema }
  );

export function sessionItemCard(item: SessionItem): NodeSchema {
  const reader = item.kind === 'highlight';
  const timestamp = item.kind === 'timestamp';
  const { id, value, placeholder } = item;
  const classes = classNames.session;
  const className = [
    classes.item,
    !timestamp && classes.readerItem,
    item.kind === 'fragment' && 'video-fragment-session-item-card'
  ]
    .filter(Boolean)
    .join(' ');
  const input: NodeSchema = {
    kind: 'textarea',
    className: timestamp
      ? classes.commentInput
      : [classes.commentInput, classes.readerNoteInput].join(' '),
    value,
    placeholder,
    dataset: reader ? { highlightInput: id } : { captureInput: id }
  };
  return element(
    'article',
    {
      className,
      dataset: reader
        ? { highlightId: id, role: 'highlight-item' }
        : { captureId: id, captureKind: item.kind, role: 'capture-item' }
    },
    [
      timestamp ? item.marker : sessionItemMarker(String(item.index)),
      div(timestamp ? classes.content : classes.readerContent, [
        timestamp
          ? null
          : element('p', { className: classes.readerSelection, text: item.selection }),
        input
      ]),
      reader
        ? sessionItemCloseButton(item.deleteLabel, 'reader:delete', { highlightId: id })
        : sessionItemCloseButton(item.deleteLabel, 'video:delete', { captureId: id })
    ]
  );
}
