import type { VideoTimestampCapture } from '@content/video/types';
import { getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';

export interface NotebookVideoCaptures {
  readCaptures(): readonly VideoTimestampCapture[];
  focusTimestamp(id: string): void;
  hideTimestamp(id: string): void;
  toggleScreenshot(id: string): void;
}

export function bindNotebookVideoCaptures(container: HTMLElement, model: NotebookVideoCaptures) {
  const doc = container.ownerDocument;
  function makeRow(id: string) {
    const row = doc.createElement('div');
    row.className = 'session-notebook-capture';
    const dot = doc.createElement('button');
    dot.className = 'session-notebook-dot';
    dot.type = 'button';
    dot.onclick = () => model.toggleScreenshot(id);
    const link = doc.createElement('a');
    link.className = 'session-notebook-link';
    link.onclick = (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      model.focusTimestamp(id);
    };
    let armed = false;
    link.onblur = link.onpointerdown = () => {
      armed = false;
    };
    link.onkeydown = (event) => {
      if (event.isComposing || !['Backspace', 'Delete'].includes(event.key)) {
        armed = false;
        return;
      }
      event.preventDefault();
      if (event.repeat) return;
      if (armed && doc.getSelection()?.toString() === link.textContent) model.hideTimestamp(id);
      else {
        armed = true;
        const selection = doc.getSelection();
        const range = doc.createRange();
        range.selectNodeContents(link);
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    };
    const photo = doc.createElement('img');
    photo.className = 'session-notebook-screenshot';
    photo.tabIndex = 0;
    photo.onclick = () => photo.focus();
    photo.onkeydown = (event) => {
      if (!event.isComposing && !event.repeat && ['Backspace', 'Delete'].includes(event.key)) {
        event.preventDefault();
        dot.focus();
        model.toggleScreenshot(id);
      }
    };
    row.append(dot, link, photo);
    let objectUrl: string | undefined;
    let source: Blob | string | undefined;
    function release() {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = undefined;
    }
    return {
      row,
      release,
      update(capture: VideoTimestampCapture) {
        const seconds = Math.floor(capture.timeSec);
        const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        const value = '[' + time + '](' + capture.url + ')';
        if (link.textContent !== value) {
          link.textContent = value;
          if (/^https?:\/\//iu.test(capture.url)) link.href = capture.url;
          else link.removeAttribute('href');
        }
        link.setAttribute('aria-label', time);
        link.hidden = capture.notebookTimestampHidden === true;
        const next =
          capture.screenshotRequested && !capture.screenshotPreparationFailed
            ? (capture.screenshot?.content?.blob ?? capture.screenshot?.dataUrl)
            : undefined;
        if (next !== source) {
          release();
          source = next;
          if (next instanceof Blob) photo.src = objectUrl = URL.createObjectURL(next);
          else if (next) photo.src = next;
          else photo.removeAttribute('src');
        }
        const labelKey = next
          ? 'schemaRuntimeVideoRemoveScreenshotLabel'
          : 'schemaRuntimeVideoCaptureScreenshotLabel';
        const label = getContentI18nResource()?.get(labelKey) ?? messages[labelKey];
        dot.title = label + ' · ' + time;
        dot.setAttribute('aria-label', dot.title);
        dot.setAttribute('aria-pressed', String(Boolean(next)));
        photo.hidden = !next;
        photo.alt = label + ' · ' + time;
      }
    };
  }
  const rows = new Map<string, ReturnType<typeof makeRow>>();
  function refresh() {
    const captures = model.readCaptures();
    const live = new Set(captures.map((capture) => capture.id));
    for (const [id, entry] of rows) {
      if (!live.has(id)) {
        entry.release();
        entry.row.remove();
        rows.delete(id);
      }
    }
    captures.forEach((capture, index) => {
      let entry = rows.get(capture.id);
      if (!entry) {
        entry = makeRow(capture.id);
        rows.set(capture.id, entry);
      }
      entry.update(capture);
      if (container.children[index] !== entry.row)
        container.insertBefore(entry.row, container.children[index] ?? null);
    });
  }
  return {
    refresh,
    dispose() {
      for (const entry of rows.values()) entry.release();
      rows.clear();
      container.replaceChildren();
    }
  };
}
