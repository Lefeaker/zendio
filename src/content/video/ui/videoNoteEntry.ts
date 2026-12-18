import type { SessionCommentDraftController } from '@content/shared/panels/sessionCommentDrafts';
import type { VideoPanelCallbacks, VideoPanelCapture } from '../application/videoPanelModel';

// The native textarea remains writable while earlier edits flush and the new timestamp
// is persisted. Only the ID returned by this add may receive its text.
export function createVideoNoteEntry(options: {
  root: HTMLElement;
  callbacks: VideoPanelCallbacks;
  drafts: SessionCommentDraftController<VideoPanelCapture>;
  setEditing(id: string | null): void;
}) {
  const root = options.root.shadowRoot;
  const field = root?.querySelector<HTMLTextAreaElement>('[data-role="add-note-input"]');
  let pending: Promise<void> | undefined;
  let composition: Promise<void> | undefined;
  field?.addEventListener('compositionstart', () => {
    composition = new Promise<void>((resolve) => {
      field.addEventListener(
        'compositionend',
        () => {
          composition = undefined;
          resolve();
        },
        { once: true }
      );
    });
  });

  function start() {
    if (!root || !field || pending) return;
    pending = options.drafts.runAfterFlush(async () => {
      const id = await options.callbacks.onAddCapture('note-input');
      if (!id) return;
      if (composition) await composition;
      const target = Array.from(
        root.querySelectorAll<HTMLTextAreaElement>('[data-capture-input]')
      ).find((input) => input.dataset.captureInput === id);
      if (!target || !field.isConnected) return;
      const active = root.activeElement === field;
      const { selectionStart, selectionEnd, selectionDirection } = field;
      if (field.value) {
        target.setRangeText(field.value, 0, 0, 'end');
        options.drafts.handleInput(target, id);
        field.value = '';
      }
      if (active) {
        options.setEditing(id);
        target.focus();
        target.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      }
    });
    const reset = () => {
      pending = undefined;
    };
    void pending.then(reset, reset);
  }

  function finish() {
    const submit = () => {
      if (field?.value) {
        field.focus();
        return;
      }
      void options.drafts.runAfterFlush(options.callbacks.onFinish);
    };
    if (pending) void pending.then(submit, () => field?.focus());
    else submit();
  }

  return { start, finish };
}
