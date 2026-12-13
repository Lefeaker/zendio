import { createPrimitiveButtonElement } from '@ui/primitives/button';
import { createTextareaElement } from '@ui/primitives/textarea';
import { bindNotebookVideoCaptures, type NotebookVideoCaptures } from './notebookVideoCaptures';
import { bindNotebookClipboard } from './notebookClipboard';
import { selectTimestampForDeletion } from './notebookTimestampDeletion';
import type { NotebookMode } from './notebookImages';
import { createContentI18nTranslator, getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import type { RuntimeSurfaceHandle } from '@content/stitch/runtimeSurfaceRenderer';

export function bindSessionNotebook(
  { root, itemList, collapseTrigger, sessionWindow, status }: RuntimeSurfaceHandle,
  model: { read(): string; write(value: string): void; video?: NotebookVideoCaptures },
  mode: NotebookMode
) {
  const doc = root.ownerDocument;
  const toggle = createPrimitiveButtonElement({
    label: '',
    iconName: 'ArrowRightLeft',
    classSlots: ['session-notebook-toggle']
  });
  const editor = createTextareaElement({
    classSlots: ['session-notebook-editor'],
    placeholder: 'Markdown…'
  });
  const sheet = doc.createElement('div');
  sheet.className = 'session-notebook-sheet';
  const captures = doc.createElement('div');
  captures.className = 'session-notebook-captures';
  const gallery = doc.createElement('div');
  gallery.className = 'session-notebook-images';
  sheet.append(captures, editor, gallery);
  const video = model.video && bindNotebookVideoCaptures(captures, model.video);
  const clipboard = bindNotebookClipboard(editor, gallery, mode, (value) => model.write(value));
  collapseTrigger.before(toggle);
  itemList.before(sheet);
  sheet.hidden = true;
  let listScroll = 0;
  let noteScroll = 0;
  editor.addEventListener('beforeinput', (event) => {
    if (
      event.isComposing ||
      !/^delete(Content|Word|SoftLine|HardLine)(Backward|Forward)$/u.test(event.inputType)
    )
      return;
    if (selectTimestampForDeletion(editor, event.inputType)) event.preventDefault();
  });

  function updateLabels() {
    const t = createContentI18nTranslator(getContentI18nResource());
    const clippings =
      t?.('sessionClippings', messages.sessionClippings) ?? messages.sessionClippings;
    const notebook = t?.('sessionNotebook', messages.sessionNotebook) ?? messages.sessionNotebook;
    toggle.title = sheet.hidden ? notebook : clippings;
    toggle.setAttribute('aria-label', toggle.title);
    editor.setAttribute('aria-label', notebook);
    const key = mode === 'reader' ? 'readerPanelStatus' : 'videoPanelStatus';
    const hint = getContentI18nResource()?.get(key);
    if (!sheet.hidden && status.textContent === hint) status.textContent = notebook;
    else if (sheet.hidden && hint && status.textContent === notebook) status.textContent = hint;
  }

  toggle.onclick = () => {
    const editing = sheet.hidden;
    const body = itemList.parentElement;
    if (editing) listScroll = body?.scrollTop ?? 0;
    else noteScroll = sheet.scrollTop;
    sheet.hidden = !editing;
    itemList.hidden = editing;
    sessionWindow.classList.toggle('session-notebook-open', editing);
    updateLabels();
    if (editing) {
      video?.refresh();
      clipboard.refresh();
      sheet.scrollTop = noteScroll;
      editor.focus({ preventScroll: true });
    } else if (body) {
      body.scrollTop = listScroll;
    }
  };

  function refresh() {
    updateLabels();
    const value = model.read();
    if (value !== editor.value) editor.value = value;
    if (!sheet.hidden) {
      video?.refresh();
      clipboard.refresh();
    }
  }

  editor.oninput = () => {
    model.write(editor.value);
    clipboard.refresh();
  };
  refresh();
  return {
    refresh,
    flush: clipboard.flush,
    dispose() {
      sessionWindow.classList.remove('session-notebook-open');
      toggle.remove();
      clipboard.dispose();
      video?.dispose();
      sheet.remove();
      itemList.hidden = false;
    }
  };
}
