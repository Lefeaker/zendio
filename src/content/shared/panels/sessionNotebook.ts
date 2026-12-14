import { readerAnnotations } from './readerAnnotations';
import { createPrimitiveButtonElement } from '@ui/primitives/button';
import type { NotebookVideoCaptures } from './notebookVideoCaptures';
import { createNotebookEditor } from './notebookEditor';
import { notebookBody, type NotebookDraft } from './notebookDocument';
import type { NotebookMode } from './notebookImages';
import { createContentI18nTranslator, getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import type { RuntimeSurfaceHandle } from '@content/stitch/runtimeSurfaceRenderer';

export interface NotebookModel {
  read(): NotebookDraft;
  source(): Promise<string>;
  write(markdown: string, base: string): void;
  video?: NotebookVideoCaptures;
}

export function bindSessionNotebook(
  { root, itemList, collapseTrigger, sessionWindow, status }: RuntimeSurfaceHandle,
  model: NotebookModel,
  mode: NotebookMode
) {
  const doc = root.ownerDocument;
  const toggle = createPrimitiveButtonElement({
    label: '',
    iconName: 'ArrowRightLeft',
    classSlots: ['session-notebook-toggle']
  });
  const editor = doc.createElement('div');
  editor.className = 'session-notebook-editor';
  editor.contentEditable = 'true';
  editor.setAttribute('role', 'textbox');
  editor.setAttribute('aria-multiline', 'true');
  const sheet = doc.createElement('div');
  sheet.className = 'session-notebook-sheet';
  const error = doc.createElement('div');
  error.setAttribute('role', 'alert');
  sheet.append(editor, error);
  let base = '';
  let layout: ReturnType<typeof readerAnnotations> | undefined;
  let revision = 0;
  const report = () => {
    error.textContent = getContentI18nResource()?.get('errorContentStorageOperationFailed') ?? '⚠';
  };
  const documentEditor = createNotebookEditor(
    editor,
    mode,
    model.video,
    (markdown) => {
      error.textContent = '';
      model.write(layout ? layout.serialize(markdown) : markdown, base);
    },
    report
  );
  collapseTrigger.before(toggle);
  itemList.before(sheet);
  sheet.hidden = true;
  let listScroll = 0;
  let noteScroll = 0;

  async function load(focus = false) {
    const current = ++revision;
    if (focus) editor.setAttribute('aria-busy', 'true');
    try {
      const next = await model.source();
      if (current !== revision || sheet.hidden) return;
      base = next;
      const body = notebookBody(next, model.read());
      layout = mode === 'reader' ? readerAnnotations(body, next) : undefined;
      documentEditor.refresh(layout?.text ?? body);
      const entering = editor.getAttribute('aria-busy') === 'true';
      editor.removeAttribute('aria-busy');
      if (entering) {
        editor.focus({ preventScroll: true });
        documentEditor.end();
        editor.scrollTop = noteScroll;
      }
    } catch {
      if (current === revision) report();
    }
  }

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
    else noteScroll = editor.scrollTop;
    sheet.hidden = !editing;
    itemList.hidden = editing;
    sessionWindow.classList.toggle('session-notebook-open', editing);
    updateLabels();
    if (editing) {
      void load(true);
    } else if (body) {
      revision++;
      body.scrollTop = listScroll;
    }
  };

  function refresh() {
    updateLabels();
    if (!sheet.hidden) void load();
  }

  refresh();
  return {
    refresh,
    flush: documentEditor.flush,
    dispose() {
      revision++;
      sessionWindow.classList.remove('session-notebook-open');
      toggle.remove();
      documentEditor.dispose();
      sheet.remove();
      itemList.hidden = false;
    }
  };
}
