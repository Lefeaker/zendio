import { deletionBoundary } from './notebookDeletion';
import { bindNotebookClipboard } from './notebookClipboard';
import { renderNotebook } from './notebookRender';
import type { NotebookMode } from './notebookImages';
import {
  type NotebookVideoCaptures,
  notebookMediaState,
  timestampSpans,
  editTimestamps,
  type TimestampSpans
} from './notebookVideoCaptures';
import { timestampDeletion, type NotebookSpan } from './notebookTimestampDeletion';

export function createNotebookEditor(
  editor: HTMLElement,
  mode: NotebookMode,
  video: NotebookVideoCaptures | undefined,
  write: (markdown: string, before: string, from: number, to: number, value: string) => void,
  report: () => void,
  onPasteError: () => void = report,
  checkpoint?: () => (() => void) | undefined
) {
  let timestamps: TimestampSpans = new Map();
  let source = '';
  let map: ReturnType<typeof renderNotebook>;
  const history: {
    from: number;
    removed: string;
    inserted: string;
    timestampId?: string;
    timestamps: TimestampSpans;
    restore?: (() => void) | undefined;
  }[] = [];
  const redo: typeof history = [];
  let composition: NotebookSpan | null = null;
  const read = () => map.read(source.length);
  const media = bindNotebookClipboard(
    editor,
    mode,
    read,
    () => source,
    replace,
    report,
    onPasteError
  );
  const deletion = timestampDeletion(editor, remove);
  const actions = { media, video, remove, timestamp: deletion.press };
  const blocked = () => !editor.isContentEditable || editor.getAttribute('aria-busy') === 'true';

  function render(at?: number) {
    deletion.clear();
    const top = editor.scrollTop;
    map = renderNotebook(editor, source, { ...actions, timestamps });
    media.afterRender();
    editor.scrollTop = top;
    if (at !== undefined) map.placeVisible(at);
  }
  function replace({ from, to }: NotebookSpan, value: string, timestampId?: string) {
    if (blocked()) return;
    history.push({
      timestamps,
      restore: checkpoint?.(),
      from,
      removed: source.slice(from, to),
      inserted: value,
      ...(timestampId ? { timestampId } : {})
    });
    if (history.length > 80) history.shift();
    redo.length = 0;
    if (timestampId) video?.hideTimestamp(timestampId, true);
    apply(from, to, value, from + value.length);
  }
  function apply(from: number, to: number, value: string, at: number, restored?: TimestampSpans) {
    timestamps = restored ?? editTimestamps(timestamps, from, to, value);
    deletion.clear();
    const before = source;
    const patched = map.editText(from, to, value, source);
    source = source.slice(0, from) + value + source.slice(to);
    if (patched) map.placeVisible(at);
    else render(at);
    write(source, before, from, to, value);
  }
  function remove(range: NotebookSpan) {
    if (blocked()) return;
    const element = map.parts.find(
      (p) => p.atomic && p.from === range.from && p.to === range.to
    )?.node;
    if (element instanceof HTMLElement && element.matches('.session-notebook-frame')) {
      element.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.click();
      return;
    }
    const captureId =
      element instanceof HTMLAnchorElement ? element.dataset.notebookCaptureId : undefined;
    if (captureId && video) {
      replace(deletion.generatedRange(source, range), '', captureId);
    } else replace(range, '');
  }

  function erase(
    backward: boolean,
    repeat = false,
    unit: 'word' | 'line' | 'character' = 'character'
  ) {
    if (deletion.confirm(repeat)) return;
    const range = read();
    const part = map.parts.find(
      (p) =>
        p.atomic &&
        (range.from === range.to
          ? backward
            ? p.to === range.from
            : p.from === range.to
          : p.from < range.to && p.to > range.from)
    );
    if (
      part?.node instanceof HTMLAnchorElement &&
      part.node.matches('.session-notebook-link') &&
      range.from >= part.from &&
      range.to <= part.to
    ) {
      deletion.press(part.node, part, repeat);
      return;
    }
    if (range.from !== range.to) {
      remove(range);
      return;
    }
    if (part) {
      remove(part);
      return;
    }
    const at = range.from;
    const edge = deletionBoundary(source, at, backward, unit);
    // Modifier deletes may not cross a generated link, marker or media slot.
    if (backward) {
      range.from = edge;
      for (const part of map.parts)
        if (part.atomic && part.to <= at) range.from = Math.max(range.from, part.to);
    } else {
      range.to = edge;
      for (const part of map.parts)
        if (part.atomic && part.from >= at) range.to = Math.min(range.to, part.from);
    }
    if (range.from !== range.to) remove(range);
  }

  function undo(reverse: boolean) {
    const stack = reverse ? redo : history;
    const item = stack.pop();
    if (!item) return;
    (reverse ? history : redo).push(item);
    const { from, removed, inserted } = item;
    if (!reverse) item.restore?.();
    if (item.timestampId) video?.hideTimestamp(item.timestampId, reverse);
    if (reverse) apply(from, from + removed.length, inserted, from + inserted.length);
    else apply(from, from + inserted.length, removed, from, item.timestamps);
  }

  editor.onpointerdown = () => {
    map.releaseCaret();
    deletion.clear();
  };
  editor.addEventListener('focusout', (event) => {
    if (!(event.relatedTarget instanceof Node) || !editor.contains(event.relatedTarget))
      deletion.clear();
  });
  editor.onkeydown = (event) => {
    event.stopPropagation();
    if (event.isComposing || composition || blocked()) return;
    if (/^(?:Arrow|Home|End|Page)/u.test(event.key)) map.releaseCaret();
    if (!['Backspace', 'Delete'].includes(event.key)) deletion.clear();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      undo(event.shiftKey);
    } else if (['Backspace', 'Delete'].includes(event.key) && event.target === editor) {
      event.preventDefault();
      erase(
        event.key === 'Backspace',
        event.repeat,
        event.metaKey ? 'line' : event.altKey || event.ctrlKey ? 'word' : 'character'
      );
    }
  };
  editor.addEventListener('beforeinput', (event) => {
    if (event.isComposing || composition || !event.cancelable) return;
    event.preventDefault();
    if (blocked()) return;
    const type = event.inputType;
    if (type === 'historyUndo' || type === 'historyRedo') undo(type === 'historyRedo');
    else if (type.startsWith('delete'))
      erase(
        type.endsWith('Backward'),
        false,
        type.includes('Word') ? 'word' : type.includes('Line') ? 'line' : 'character'
      );
    else if (type === 'insertParagraph' || type === 'insertLineBreak') replace(read(), '\n');
    else if (type.startsWith('insert') && event.data !== null) replace(read(), event.data);
  });
  editor.addEventListener('compositionstart', () => {
    composition = read();
  });
  editor.addEventListener('compositionend', (event) => {
    const range = composition;
    composition = null;
    if (range && event.data) replace(range, event.data);
    else render(range?.from);
  });
  editor.oninput = () => {
    if (composition || blocked()) return;
    // Some engines replace all editable content without a cancellable beforeinput.
    if (!editor.querySelector('.notebook-line'))
      replace({ from: 0, to: source.length }, editor.innerText);
  };
  editor.ondragover = editor.ondrop = (event) => event.preventDefault();
  editor.oncopy = editor.oncut = (event) => {
    const range = read();
    if (range.from === range.to) return;
    event.preventDefault();
    event.clipboardData?.setData('text/plain', source.slice(range.from, range.to));
    if (event.type === 'cut' && !blocked()) remove(range);
  };
  render();
  let previousMedia: ReturnType<typeof notebookMediaState> = [];
  return {
    end: () => map.place(source.length),
    refresh(value: string, generated = value) {
      if (composition) return;
      const mediaState = notebookMediaState(video);
      if (
        source === value &&
        previousMedia.length === mediaState.length &&
        mediaState.every((v, i) => v === previousMedia[i])
      )
        return;
      previousMedia = mediaState;
      timestamps = timestampSpans(video, value, generated);
      const focused = editor.matches(':focus');
      const at = focused ? read().to : undefined;
      if (value !== source) {
        history.length = redo.length = 0;
        source = value;
      }
      render(at);
    },
    flush: () => media.flush(),
    dismiss: media.dismiss,
    dispose: media.dispose
  };
}
