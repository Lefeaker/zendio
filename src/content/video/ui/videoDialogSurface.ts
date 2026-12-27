import { VIDEO_MODE_PANEL_ICON_PATH } from '@shared/assets/iconPaths';
import type { VideoPanelCapture, VideoPanelTexts } from '../application/videoPanelModel';
import type { ExportDestinationSurfacePreview, RuntimeSurfaceContent } from '@ui/stitch-runtime';
import { createVideoSurfaceContent } from '@content/stitch/runtimeSurfaceContent';

interface VideoDialogSurfaceOptions {
  texts: VideoPanelTexts;
  captures: VideoPanelCapture[];
  counter: string;
  resolveAssetUrl: ((path: string) => string) | undefined;
  currentPart: number | undefined;
  destination: ExportDestinationSurfacePreview | undefined;
  editingCaptureId: string | null;
}

function panelIcon(resolve: VideoDialogSurfaceOptions['resolveAssetUrl']) {
  try {
    return resolve?.(VIDEO_MODE_PANEL_ICON_PATH) ?? VIDEO_MODE_PANEL_ICON_PATH;
  } catch {
    return VIDEO_MODE_PANEL_ICON_PATH;
  }
}

export function createVideoDialogSurfaceContent({
  texts,
  captures,
  counter,
  resolveAssetUrl,
  currentPart,
  destination,
  editingCaptureId
}: VideoDialogSurfaceOptions): RuntimeSurfaceContent {
  const content = createVideoSurfaceContent({
    texts,
    captures,
    counter,
    iconUrl: panelIcon(resolveAssetUrl),
    ...(destination ? { destination } : {}),
    actions: [
      { id: 'video:finish', label: texts.finish, variant: 'primary' },
      { id: 'video:cancel', label: texts.cancel, variant: 'ghost' }
    ]
  });
  if (currentPart) content.video.currentPart = currentPart;
  content.video.captures = content.video.captures.map((capture) =>
    capture.id === editingCaptureId ? { ...capture, editing: true } : capture
  );
  return content;
}
