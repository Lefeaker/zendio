import { bindNotebookVideoCaptures, type NotebookVideoCaptures } from './notebookVideoCaptures';
import { bindNotebookClipboard } from './notebookClipboard';
import { selectTimestampForDeletion } from './notebookTimestampDeletion';
import type { NotebookMode } from './notebookImages';
import { createContentI18nTranslator, getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import type { RuntimeSurfaceHandle } from '@content/stitch/runtimeSurfaceRenderer';

export function bindSessionNotebook(
  { root, itemList }: RuntimeSurfaceHandle,
  model: { read(): string; write(value: string): void; video?: NotebookVideoCaptures },
  mode: NotebookMode
) {
  const doc = root.ownerDocument;
  const controls = doc.createElement('div');
  controls.className = 'session-notebook-controls';
  const clippings = doc.createElement('button');
  const notebook = doc.createElement('button');
  clippings.type = notebook.type = 'button';
  controls.append(clippings, notebook);
  const editor = doc.createElement('textarea');
  editor.className = 'session-notebook-editor';
  const sheet = doc.createElement('div');
  sheet.className = 'session-notebook-sheet';
  const captures = doc.createElement('div');
  const gallery = doc.createElement('div');
  gallery.className = 'session-notebook-images';
  sheet.append(captures, editor, gallery);
  const video = model.video && bindNotebookVideoCaptures(captures, model.video);
  const clipboard = bindNotebookClipboard(editor, gallery, mode, (value) => model.write(value));
  itemList.before(controls, sheet);
  editor.addEventListener('beforeinput', (event) => {
    if (
      event.isComposing ||
      !/^delete(Content|Word|SoftLine|HardLine)(Backward|Forward)$/u.test(event.inputType)
    )
      return;
    if (selectTimestampForDeletion(editor, event.inputType)) event.preventDefault();
  });

  function select(editing: boolean) {
    clippings.setAttribute('aria-pressed', String(!editing));
    notebook.setAttribute('aria-pressed', String(editing));
    itemList.parentElement?.classList.toggle('session-notebook-open', editing);
    sheet.hidden = !editing;
    if (editing) {
      video?.refresh();
      clipboard.refresh();
    }
    itemList.hidden = editing;
    if (editing) editor.focus();
  }

  function refresh() {
    const t = createContentI18nTranslator(getContentI18nResource());
    clippings.textContent =
      t?.('sessionClippings', messages.sessionClippings) ?? messages.sessionClippings;
    notebook.textContent =
      t?.('sessionNotebook', messages.sessionNotebook) ?? messages.sessionNotebook;
    editor.setAttribute('aria-label', notebook.textContent);
    const value = model.read();
    if (value !== editor.value) editor.value = value;
    if (!sheet.hidden) {
      video?.refresh();
      clipboard.refresh();
    }
  }

  clippings.onclick = () => select(false);
  notebook.onclick = () => select(true);
  editor.oninput = () => {
    model.write(editor.value);
    clipboard.refresh();
  };
  refresh();
  select(false);
  return {
    refresh,
    flush: clipboard.flush,
    dispose() {
      itemList.parentElement?.classList.remove('session-notebook-open');
      controls.remove();
      clipboard.dispose();
      video?.dispose();
      sheet.remove();
      itemList.hidden = false;
    }
  };
}
