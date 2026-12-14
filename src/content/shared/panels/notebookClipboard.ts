import { serializedAttachmentContentToBlob } from '@shared/attachments/clipAttachmentBinary';
import { loadNotebookImage, storeNotebookImage, type NotebookMode } from './notebookImages';
import type { NotebookSpan } from './notebookTimestampDeletion';

export function bindNotebookClipboard(
  editor: HTMLElement,
  mode: NotebookMode,
  selection: () => NotebookSpan,
  read: () => string,
  insert: (range: NotebookSpan, value: string) => void,
  report: () => void,
  onFailure: () => void = report
) {
  const abort = new AbortController();
  const urls = new Map<string, Promise<string>>();
  const frames = new Map<Blob, string>();
  let pending = Promise.resolve();
  let failed = false;
  const usedUrls = new Set<string>();
  const usedFrames = new Set<Blob>();
  function preview(img: HTMLImageElement, id: string) {
    usedUrls.add(id);
    let url = urls.get(id);
    if (!url) {
      url = loadNotebookImage(id, mode).then((attachment) => {
        const blob = serializedAttachmentContentToBlob(
          { kind: 'base64', binary: attachment.content },
          attachment.mimeType
        );
        return URL.createObjectURL(blob);
      });
      urls.set(id, url);
    }
    void url
      .then((value) => {
        if (!abort.signal.aborted && editor.contains(img)) img.src = value;
      })
      .catch(() => {
        if (urls.get(id) === url) urls.delete(id);
        if (editor.contains(img)) report();
      });
  }
  function paste(e: ClipboardEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!editor.isContentEditable) return;
    const files = Array.from(e.clipboardData?.files ?? []).filter((file) =>
      file.type.startsWith('image/')
    );
    const range = selection();
    const original = read();
    if (!files.length) {
      const text = e.clipboardData?.getData('text/plain');
      if (text) insert(range, text.replace(/\r\n?/gu, '\n'));
      return;
    }
    pending = pending
      .then(async () => {
        const links: string[] = [];
        for (const file of files) {
          const id = await storeNotebookImage(file, mode, abort.signal);
          const name = file.name.replace(/[[\]\\\r\n]/gu, '_');
          links.push('![' + name + '](aiob-attachment:' + id + ')');
        }
        if (abort.signal.aborted) return;
        if (!editor.isContentEditable || editor.getAttribute('aria-busy') === 'true')
          throw new Error('NOTEBOOK_BUSY');
        // Never overwrite text typed while the worker was storing an image.
        const at = selection().to;
        const target = read() === original ? range : { from: at, to: at };
        insert(target, links.join('\n'));
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          failed = true;
          onFailure();
        }
      });
  }
  editor.addEventListener('paste', paste);
  return {
    preview,
    frame: (blob: Blob) => {
      usedFrames.add(blob);
      let value = frames.get(blob);
      if (!value) {
        value = URL.createObjectURL(blob);
        frames.set(blob, value);
      }
      return value;
    },
    afterRender() {
      for (const [id, url] of urls)
        if (!usedUrls.has(id)) {
          urls.delete(id);
          void url.then((value) => URL.revokeObjectURL(value)).catch(() => {});
        }
      for (const [blob, url] of frames)
        if (!usedFrames.has(blob)) {
          frames.delete(blob);
          URL.revokeObjectURL(url);
        }
      usedUrls.clear();
      usedFrames.clear();
    },
    async flush() {
      let last;
      do {
        last = pending;
        await last;
      } while (last !== pending);
      if (failed || abort.signal.aborted) throw new Error('NOTEBOOK_PASTE_INCOMPLETE');
    },
    dismiss: () => {
      failed = false;
    },
    dispose: () => {
      abort.abort();
      editor.removeEventListener('paste', paste);
      for (const url of urls.values())
        void url.then((value) => URL.revokeObjectURL(value)).catch(() => {});
      for (const value of frames.values()) URL.revokeObjectURL(value);
      frames.clear();
      urls.clear();
    }
  };
}
