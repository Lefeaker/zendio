import type { VideoPanelCapture, VideoPanelTexts } from '../application/videoPanelModel';
import type { ExportDestinationSurfacePreview, RuntimeSurfaceContent } from '@ui/stitch-runtime';
import { createVideoSurfaceContent } from '@content/stitch/runtimeSurfaceContent';

interface VideoDialogSurfaceOptions {
  texts: VideoPanelTexts;
  captures: VideoPanelCapture[];
  counter: string;
  iconUrl: string;
  destination: ExportDestinationSurfacePreview | undefined;
  editingCaptureId: string | null;
}

export function createVideoDialogSurfaceContent({
  texts,
  captures,
  counter,
  iconUrl,
  destination,
  editingCaptureId
}: VideoDialogSurfaceOptions): RuntimeSurfaceContent {
  const content = createVideoSurfaceContent({
    texts,
    captures,
    counter,
    iconUrl,
    ...(destination ? { destination } : {}),
    actions: [
      { id: 'video:finish', label: texts.finish, variant: 'primary' },
      { id: 'video:cancel', label: texts.cancel, variant: 'ghost' }
    ]
  });
  content.video.captures = content.video.captures.map((capture) =>
    capture.id === editingCaptureId ? { ...capture, editing: true } : capture
  );
  return content;
}
