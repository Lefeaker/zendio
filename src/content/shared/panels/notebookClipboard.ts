import { getContentI18nResource } from '@content/i18n/context';
import { serializedAttachmentContentToBlob } from '@shared/attachments/clipAttachmentBinary';
import {
  loadNotebookImage,
  notebookImageIds,
  storeNotebookImage,
  type NotebookMode
} from './notebookImages';

export function bindNotebookClipboard(
  editor: HTMLTextAreaElement,
  gallery: HTMLElement,
  mode: NotebookMode,
  write: (value: string) => void
) {
  const doc = editor.ownerDocument;
  const abort = new AbortController();
  const error = doc.createElement('div');
  error.setAttribute('role', 'alert');
  gallery.after(error);
  const images = new Map<string, { img: HTMLImageElement; url?: string }>();
  let pending = Promise.resolve();
  function report() {
    error.textContent = getContentI18nResource()?.get('errorContentStorageOperationFailed') ?? '⚠';
  }
  function refresh() {
    const ids = notebookImageIds(editor.value);
    for (const [id, item] of images) {
      if (ids.includes(id)) continue;
      if (item.url) URL.revokeObjectURL(item.url);
      item.img.remove();
      images.delete(id);
    }
    for (const [index, id] of ids.entries()) {
      let item = images.get(id);
      if (!item) {
        const img = doc.createElement('img');
        img.alt = '🖼';
        item = { img };
        images.set(id, item);
        const entry = item;
        void loadNotebookImage(id, mode)
          .then((attachment) => {
            if (images.get(id) !== entry) return;
            const blob = serializedAttachmentContentToBlob(
              { kind: 'base64', binary: attachment.content },
              attachment.mimeType
            );
            img.src = entry.url = URL.createObjectURL(blob);
          })
          .catch(() => {
            if (images.get(id) === entry) report();
          });
      }
      if (gallery.children[index] !== item.img)
        gallery.insertBefore(item.img, gallery.children[index] ?? null);
    }
  }
  function paste(event: ClipboardEvent) {
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
      file.type.startsWith('image/')
    );
    if (!files.length || editor.readOnly) return;
    event.preventDefault();
    event.stopPropagation();
    const original = editor.value,
      start = editor.selectionStart,
      end = editor.selectionEnd;
    pending = pending
      .then(async () => {
        const links = [];
        for (const file of files) {
          const id = await storeNotebookImage(file, mode, abort.signal);
          links.push(
            '![' + file.name.replace(/[[\]\\\r\n]/gu, '_') + '](aiob-attachment:' + id + ')'
          );
        }
        if (abort.signal.aborted) return;
        const unchanged = editor.value === original;
        editor.setRangeText(
          links.join('\n'),
          unchanged ? start : Math.min(start, editor.value.length),
          unchanged ? end : Math.min(start, editor.value.length),
          unchanged ? 'end' : 'preserve'
        );
        write(editor.value);
        error.textContent = '';
        refresh();
      })
      .catch(() => {
        if (!abort.signal.aborted) report();
      });
  }
  editor.addEventListener('paste', paste);
  return {
    refresh,
    flush: () => pending,
    dispose() {
      abort.abort();
      editor.removeEventListener('paste', paste);
      for (const item of images.values()) if (item.url) URL.revokeObjectURL(item.url);
      images.clear();
      error.remove();
    }
  };
}
