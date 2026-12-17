import type { NotebookEdit } from './notebookFrames';
import { SESSION_DRAFT_MAX_ENVELOPE_BYTES } from '@shared/sessionDrafts/types';
import { readerProjection } from './readerAnnotations';
import { createPrimitiveButtonElement } from '@ui/primitives/button';
import type { NotebookVideoCaptures } from './notebookVideoCaptures';
import { createNotebookEditor } from './notebookEditor';
import {
  prepareNotebook,
  type InlineMarks,
  type NotebookSource,
  type NotebookDraft
} from './notebookDocument';
import type { NotebookMode } from './notebookImages';
import { createContentI18nTranslator, getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import type { RuntimeSurfaceHandle } from '@content/stitch/runtimeSurfaceRenderer';

export interface NotebookModel {
  bindFlush?(flush: () => Promise<boolean>): () => void;
  read(): NotebookDraft;
  source(): Promise<NotebookSource>;
  setPasteFailure?(failed: boolean): Promise<void>;
  write(
    markdown: string,
    base: string,
    ids?: string[],
    inlineMarks?: InlineMarks,
    edit?: NotebookEdit
  ): void | Promise<void>;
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
  const dismiss = doc.createElement('button');
  dismiss.type = 'button';
  dismiss.hidden = true;
  const recovery = doc.createElement('textarea');
  recovery.readOnly = true;
  recovery.hidden = true;
  recovery.onfocus = () => recovery.select();
  recovery.onkeydown = (event) => event.stopPropagation();
  const warning = doc.createElement('div');
  warning.setAttribute('role', 'alert');
  let saveVersion = 0;
  let projecting = false;
  const retention = doc.createElement('div');
  retention.setAttribute('role', 'status');
  sheet.append(editor, error, dismiss, warning, recovery, retention);
  let base = '';
  let ids: string[] | undefined;
  let layout: ReturnType<typeof readerProjection> | undefined;
  let revision = 0;
  const report = () => {
    error.textContent = getContentI18nResource()?.get('saveFailureExtraction') ?? '⚠';
    dismiss.textContent = getContentI18nResource()?.get('learningUpdateDismiss') ?? '×';
    dismiss.hidden = false;
  };
  const documentEditor = createNotebookEditor(
    editor,
    mode,
    model.video,
    (markdown, before, from, to, value) => {
      const edit = { before, from, to, value };
      const projected = layout?.apply(markdown, base, edit);
      const text = projected?.text ?? markdown;
      base = projected?.base ?? base;
      revision++;
      const version = ++saveVersion;
      if (!recovery.hidden) recovery.value = text;
      void persist();
      async function persist() {
        try {
          projecting = true;
          let saving;
          try {
            saving = model.write(
              text,
              base,
              ids,
              projected?.inlineMarks,
              mode === 'video' ? edit : undefined
            );
          } finally {
            projecting = false;
          }
          base = model.read().notebookBase ?? base;
          await saving;
          if (version !== saveVersion) return;
          warning.textContent = '';
          recovery.hidden = true;
          recovery.value = '';
        } catch (reason) {
          if (version !== saveVersion) return;
          const limit = reason instanceof Error && reason.message.includes('PAYLOAD_TOO_LARGE');
          const copy = 'Ctrl / ⌘ + C';
          const message = getContentI18nResource()?.get('aiConfigSaveFailed') ?? '⚠';
          const size = limit ? ' (> ' + SESSION_DRAFT_MAX_ENVELOPE_BYTES / 1024 + ' KiB)' : '';
          warning.textContent = message + size + ' · ' + copy;
          recovery.setAttribute('aria-label', copy);
          recovery.value = text;
          recovery.hidden = false;
        }
      }
    },
    report,
    () => {
      report();
      void model.setPasteFailure?.(true).catch(report);
    },
    () => layout?.checkpoint()
  );
  dismiss.onclick = () => {
    documentEditor.dismiss();
    void model.setPasteFailure?.(false).catch(report);
    dismiss.hidden = true;
    error.textContent = '';
  };
  async function flush() {
    try {
      await documentEditor.flush();
      if (model.read().notebookMeta?.pasteFailed) throw new Error('NOTEBOOK_PASTE_INCOMPLETE');
      return true;
    } catch {
      if (sheet.hidden) toggle.click();
      report();
      return false;
    }
  }
  const unbind = model.bindFlush?.(flush);
  collapseTrigger.before(toggle);
  itemList.before(sheet);
  sheet.hidden = true;
  let listScroll = 0;
  let noteScroll = 0;

  async function load(focus = false) {
    const current = ++revision;
    if (focus) {
      editor.setAttribute('aria-busy', 'true');
      editor.setAttribute('aria-readonly', 'true');
      editor.contentEditable = 'false';
    }
    try {
      const snapshot = await model.source();
      if (current !== revision || sheet.hidden) return;
      const note = model.read();
      const { body, source } = prepareNotebook(snapshot, note);
      base = source.base ?? source.body;
      ids = source.ids;
      if (note.notebookMeta?.pasteFailed) report();
      const limited = note.notebookMeta?.limited;
      retention.textContent = limited
        ? (getContentI18nResource()?.get('sessionClippings') ?? messages.sessionClippings) +
          ' ' +
          limited.join(' / ')
        : '';
      if (note.notebookMeta?.detached) report();
      layout =
        mode === 'reader' ? readerProjection(body, source.body, source.inlineMarks) : undefined;
      documentEditor.refresh(layout?.text ?? body, base);
      const entering = editor.getAttribute('aria-busy') === 'true';
      editor.removeAttribute('aria-busy');
      if (entering) {
        const host = root.getRootNode();
        if (host instanceof ShadowRoot && host.host.hasAttribute('data-session-recovery')) return;
        editor.removeAttribute('aria-readonly');
        editor.contentEditable = 'true';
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
    const showNotebook = !sheet.hidden && !sessionWindow.classList.contains('is-collapsed');
    if (status.dataset.sessionHint)
      status.title = showNotebook ? notebook : status.dataset.sessionHint;
    const hint = status.dataset.sessionCount ?? getContentI18nResource()?.get(key);
    if (showNotebook && status.textContent === hint) status.textContent = notebook;
    else if (!showNotebook && hint && status.textContent === notebook) status.textContent = hint;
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
    if (!sheet.hidden && !projecting) void load();
  }

  refresh();
  return {
    refresh,
    flush,
    dispose() {
      revision++;
      sessionWindow.classList.remove('session-notebook-open');
      toggle.remove();
      saveVersion++;
      unbind?.();
      documentEditor.dispose();
      sheet.remove();
      itemList.hidden = false;
    }
  };
}
