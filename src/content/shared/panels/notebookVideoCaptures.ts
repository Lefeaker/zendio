import type { VideoTimestampCapture } from '@content/video/types';
import { createContentI18nTranslator, getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';

export interface NotebookVideoCaptures {
  readCaptures(): readonly VideoTimestampCapture[];
  focusTimestamp(id: string): void;
  hideTimestamp(id: string, hidden: boolean): void;
  toggleScreenshot(id: string): void;
}

export function createFrame(
  doc: Document,
  capture: VideoTimestampCapture,
  model: NotebookVideoCaptures,
  url: (blob: Blob) => string
) {
  const slot = doc.createElement('span');
  slot.className = 'session-notebook-frame';
  slot.contentEditable = 'false';
  const source =
    capture.screenshotRequested && !capture.screenshotPreparationFailed
      ? (capture.screenshot?.content?.blob ?? capture.screenshot?.dataUrl)
      : undefined;
  const labelKey = source
    ? 'schemaRuntimeVideoRemoveScreenshotLabel'
    : 'schemaRuntimeVideoCaptureScreenshotLabel';
  const translate = createContentI18nTranslator(getContentI18nResource());
  const label = translate?.(labelKey, messages[labelKey]) ?? messages[labelKey];
  const dot = doc.createElement('button');
  dot.className = 'session-notebook-dot';
  dot.type = 'button';
  dot.title = label;
  dot.setAttribute('aria-label', label);
  dot.setAttribute('aria-pressed', String(Boolean(source)));
  dot.onclick = () => model.toggleScreenshot(capture.id);
  slot.append(dot);
  if (source) {
    const photo = doc.createElement('img');
    photo.className = 'session-notebook-screenshot';
    photo.tabIndex = 0;
    photo.alt = label;
    photo.draggable = false;
    photo.src = typeof source === 'string' ? source : url(source);
    photo.onclick = () => photo.focus();
    photo.onkeydown = (e) => {
      if (!e.isComposing && !e.repeat && ['Backspace', 'Delete'].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        dot.focus();
        dot.click();
      }
    };
    slot.append(photo);
  }
  return slot;
}

export function notebookMediaState(video: NotebookVideoCaptures | undefined) {
  return (
    video
      ?.readCaptures()
      .flatMap((c) => [
        c.id,
        c.screenshotRequested,
        c.screenshot?.content?.blob,
        c.screenshot?.dataUrl,
        c.screenshotPreparationFailed
      ]) ?? []
  );
}
