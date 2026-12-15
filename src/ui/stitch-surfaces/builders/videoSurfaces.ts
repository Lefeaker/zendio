import type { NodeSchema, RuntimeSessionLabels, VideoSurfaceCapture } from '@ui/stitch-runtime';
import { div, element } from './primitives';
import { runtimeClassNames as classNames } from './classNames';
import { sessionItemCard, videoTimestampMarker } from './surfaceSessionItems';

export function videoCaptureItem(
  capture: VideoSurfaceCapture,
  labels: RuntimeSessionLabels,
  screenshotLabels?: {
    capture: string;
    remove: string;
  }
): NodeSchema {
  if (capture.kind === 'fragment') {
    return sessionItemCard({
      kind: 'fragment',
      id: capture.id,
      index: capture.index,
      selection: capture.fullText ?? capture.summary,
      value: capture.draft ?? capture.comment ?? capture.commentPreview ?? '',
      placeholder: labels.fragmentNotePlaceholder ?? labels.notePlaceholder,
      deleteLabel: labels.deleteLabel
    });
  }
  return sessionItemCard({
    kind: 'timestamp',
    id: capture.id,
    marker: videoTimestampMarker(capture, screenshotLabels),
    value: capture.draft ?? capture.comment ?? '',
    placeholder: labels.notePlaceholder,
    deleteLabel: labels.deleteLabel
  });
}

export function videoAddCaptureItem(label: string, placeholder: string): NodeSchema {
  return element(
    'article',
    { className: [classNames.session.item, classNames.session.addCaptureItem].join(' ') },
    [
      div(classNames.session.marker, [
        element('button', {
          className: classNames.session.addCaptureButton,
          type: 'button',
          text: '+',
          ariaLabel: label,
          dataset: { actionId: 'video:add', role: 'add-btn' },
          onClick: { id: 'video:add' }
        })
      ]),
      div(classNames.session.content, [
        {
          kind: 'input',
          className: classNames.session.commentInput,
          type: 'text',
          value: '',
          placeholder,
          readOnly: true,
          dataset: { actionId: 'video:add-note', role: 'add-note-input' },
          onClick: { id: 'video:add-note' }
        }
      ])
    ]
  );
}
