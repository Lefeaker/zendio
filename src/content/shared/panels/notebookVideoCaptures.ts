import { frameToken, notebookRows, replaceFrameSlots } from './notebookFrames';
import type { VideoTimestampCapture } from '@content/video/types';
import { createContentI18nTranslator, getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';

export interface NotebookVideoCaptures {
  readCaptures(): readonly VideoTimestampCapture[];
  focusTimestamp(id: string): void;
  hideTimestamp(id: string, hidden: boolean): void;
  toggleScreenshot(id: string): void;
  screenshotRequiresPart?(capture: VideoTimestampCapture): number | '?' | undefined;
  screenshotState?(
    capture: VideoTimestampCapture
  ): import('@content/video/application/videoPanelModel').VideoScreenshotState;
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
  const status = model.screenshotState?.(capture);
  const selected = status
    ? status !== 'off'
    : Boolean(
        source ||
        (capture.screenshotRequested &&
          capture.screenshotPreparationFailed &&
          capture.screenshotRef)
      );
  const labelKey = selected
    ? 'schemaRuntimeVideoRemoveScreenshotLabel'
    : 'schemaRuntimeVideoCaptureScreenshotLabel';
  const translate = createContentI18nTranslator(getContentI18nResource());
  const action = translate?.(labelKey, messages[labelKey]) ?? messages[labelKey];
  const required = model.screenshotRequiresPart?.(capture);
  const label = required ? `${action} → P${required}` : action;
  const dot = doc.createElement('button');
  dot.className = 'session-notebook-dot';
  if (status) dot.dataset.screenshotState = status;
  dot.type = 'button';
  dot.disabled = Boolean(required);
  dot.title = label;
  dot.setAttribute('aria-label', label);
  dot.setAttribute('aria-pressed', String(selected));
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
        video.screenshotState?.(c),
        video.screenshotRequiresPart?.(c),
        c.notebookTimestampHidden,
        c.screenshotRequested,
        c.screenshot?.content?.blob,
        c.screenshot?.dataUrl,
        c.screenshotPreparationFailed
      ]) ?? []
  );
}

// Offsets refer to the generated Markdown, before the editor hides list
// markers. The generated row includes pending comments as displayed.
export type TimestampSpans = ReadonlyMap<number, { id: string; end: number }>;
export function timestampSpans(
  video: NotebookVideoCaptures | undefined,
  markdown: string,
  generated: string
): TimestampSpans {
  const owned = new Map<number, { id: string; end: number }>();
  if (!video) return owned;
  const visible = new Map(
    video
      .readCaptures()
      .filter((c) => !c.notebookTimestampHidden)
      .map((c) => [frameToken(c.id), c])
  );
  const rows = notebookRows(generated);
  const byFrame = new Map<string, string>();
  rows.forEach((row, i) => {
    if (row.startsWith('\t') && i && visible.has(row.slice(1)))
      byFrame.set(row.slice(1), rows[i - 1]);
  });
  const seen = new Map<string, number>();
  replaceFrameSlots(markdown, (token, indent, end) => {
    const row = byFrame.get(token);
    const capture = visible.get(token);
    if (!row || !capture || indent !== '\n\t') return;
    const at = end - row.length;
    const marker = /^\d+\. /u.exec(row)?.[0];
    if (!marker || at < 0 || (at > 0 && markdown[at - 1] !== '\n') || !markdown.startsWith(row, at))
      return;
    const from = at + marker.length;
    const time = /^\[(?:P(?:\d{1,4}|\?) )?\d+:[\d:]+\]/u.exec(row.slice(marker.length))?.[0];
    if (!time) return;
    const link = time + '(' + capture.url + ')';
    if (!row.startsWith(link, marker.length)) return;
    const other = seen.get(token);
    if (other !== undefined) owned.delete(other);
    else {
      owned.set(from, { id: capture.id, end: from + link.length });
      seen.set(token, from);
    }
    return undefined;
  });
  return owned;
}

export function editTimestamps(
  spans: TimestampSpans,
  from: number,
  to: number,
  value: string
): TimestampSpans {
  if (!spans.size) return spans;
  const next = new Map<number, { id: string; end: number }>();
  const shift = value.length - (to - from);
  for (const [start, span] of spans) {
    if (span.end <= from) next.set(start, span);
    else if (start >= to) next.set(start + shift, { id: span.id, end: span.end + shift });
  }
  return next;
}
