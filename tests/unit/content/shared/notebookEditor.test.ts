// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNotebookEditor } from '@content/shared/panels/notebookEditor';
import * as images from '@content/shared/panels/notebookImages';

const originalRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');

function mount(
  text: string,
  video?: import('@content/shared/panels/notebookVideoCaptures').NotebookVideoCaptures
) {
  const element = document.createElement('div');
  document.body.append(element);
  // jsdom has selection ranges, but no layout or native editing host.
  if (!originalRect)
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => new DOMRect()
    });
  Object.defineProperty(element, 'isContentEditable', { get: () => true });
  const write = vi.fn();
  const failure = vi.fn();
  const editor = createNotebookEditor(element, video ? 'video' : 'reader', video, write, failure);
  editor.refresh(text);
  editor.end();

  const input = (inputType: string, data: string | null = null) =>
    element.dispatchEvent(new InputEvent('beforeinput', { inputType, data, cancelable: true }));
  const key = (key: string, options: KeyboardEventInit = {}) =>
    element.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...options }));
  const clipboard = (type: string, text = '', files: File[] = []) => {
    const event = new Event(type, { cancelable: true });
    const setData = vi.fn();
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: () => text, setData, files }
    });
    element.dispatchEvent(event);
    return setData;
  };
  const select = (from: number, to: number) => {
    const node = element.querySelector('.notebook-line')?.firstChild;
    if (!node) throw new Error('Missing notebook text');
    document.getSelection()?.setBaseAndExtent(node, from, node, to);
  };
  return { element, editor, input, key, clipboard, write, failure, select };
}

describe('notebook Markdown editing', () => {
  afterEach(() => {
    if (!originalRect) Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('commits one composition over the original selection despite a delayed refresh', () => {
    const { editor, select, element, input, key, write } = mount('before old after');
    select(7, 10);
    element.dispatchEvent(new CompositionEvent('compositionstart'));
    input('insertCompositionText', 'zhong');
    key('Backspace');
    editor.refresh('stale');
    expect(write).not.toHaveBeenCalled();
    element.dispatchEvent(new CompositionEvent('compositionend', { data: '中文' }));
    expect(write).toHaveBeenCalledExactlyOnceWith(
      'before 中文 after',
      'before old after',
      7,
      10,
      '中文'
    );
    expect(element.textContent).toBe('before 中文 after');
    key('z', { metaKey: true });
    expect(element.textContent).toBe('before old after');
    key('z', { ctrlKey: true, shiftKey: true });
    expect(element.textContent).toBe('before 中文 after');
  });

  it('preserves surrogate pairs and invalidates redo after a new edit or external refresh', () => {
    const { editor, element, key, input, write, select } = mount('A😀');
    key('Backspace');
    expect(write).toHaveBeenLastCalledWith('A', 'A😀', 1, 3, '');
    input('historyUndo');
    select(1, 1);
    input('deleteContentForward');
    expect(write).toHaveBeenLastCalledWith('A', 'A😀', 1, 3, '');
    input('historyUndo');
    input('insertText', 'B');
    input('historyRedo');
    expect(element.textContent).toBe('AB😀');
    editor.refresh('replacement');
    input('historyUndo');
    expect(element.textContent).toBe('replacement');
    expect(write).toHaveBeenCalledTimes(5);
  });

  it('copies the original Markdown and refuses mutations while a write is pending', () => {
    const { element, select, key, input, clipboard, write } = mount('alpha **bold**');
    document.getSelection()?.selectAllChildren(element);
    element.setAttribute('aria-busy', 'true');
    expect(clipboard('cut')).toHaveBeenCalledWith('text/plain', 'alpha **bold**');
    key('Delete');
    input('insertText', 'oops');
    clipboard('paste', 'oops');
    expect(write).not.toHaveBeenCalled();
    element.removeAttribute('aria-busy');
    select(5, 0);
    clipboard('paste', 'one\r\ntwo\rthree');
    expect(write).toHaveBeenCalledExactlyOnceWith(
      'one\ntwo\nthree **bold**',
      'alpha **bold**',
      0,
      5,
      'one\ntwo\nthree'
    );
    expect(element.querySelectorAll('.notebook-line')).toHaveLength(3);
    expect(element.querySelector('strong')?.textContent).toBe('bold');
  });

  it('hides only the generated timestamp when a pending comment contains the same numbered URL', async () => {
    const { frameToken } = await import('@content/shared/panels/notebookFrames');
    const url = 'https://example.org?t=0';
    const link = '1. [0:00](' + url + ') ';
    const note = 'Keep\n' + link + 'handwritten';
    const hidden = note + '\n\t' + frameToken('x');
    const video = {
      readCaptures: (): import('@content/video/types').VideoTimestampCapture[] => [
        { id: 'x', kind: 'timestamp', timeSec: 0, createdAt: 1, url, comment: '' }
      ],
      focusTimestamp: vi.fn(),
      hideTimestamp: vi.fn(),
      toggleScreenshot: vi.fn()
    };
    const { element, key, write, editor } = mount(link + hidden, video);
    const writes: { body: string; hidden: boolean }[] = [];
    let isHidden = false;
    video.hideTimestamp.mockImplementation((id: string, value: boolean) => {
      expect(id).toBe('x');
      isHidden = value;
    });
    write.mockImplementation((body: string) => writes.push({ body, hidden: isHidden }));
    const owners = () =>
      Array.from(element.querySelectorAll('a'), (el) => el.dataset.notebookCaptureId);
    expect.soft(owners()).toEqual(['x', undefined]);
    const stamp = element.querySelector('a');
    if (!stamp) throw new Error('No timestamp');
    for (let i = 0; i < 2; i++)
      stamp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true }));
    expect.soft(owners()).toEqual([undefined]);
    expect(write.mock.calls.at(-1)?.[0]).toBe(hidden);
    expect(video.hideTimestamp).toHaveBeenCalledWith('x', true);
    key('z', { metaKey: true });
    expect(owners()).toEqual(['x', undefined]);
    key('z', { metaKey: true, shiftKey: true });
    expect(owners()).toEqual([undefined]);
    expect(writes).toEqual([
      { body: hidden, hidden: true },
      { body: link + hidden, hidden: false },
      { body: hidden, hidden: true }
    ]);
    editor.dispose();
  });

  it('keeps pasted part links navigable without a generated video capture', () => {
    for (const model of [
      undefined,
      {
        readCaptures: () => [],
        focusTimestamp: vi.fn(),
        hideTimestamp: vi.fn(),
        toggleScreenshot: vi.fn()
      }
    ]) {
      const { element, editor } = mount('[P2 0:05](https://example.org/chapter)', model);
      const anchor = element.querySelector('a');
      if (!anchor) throw new Error('Missing handwritten link');
      const inspect = vi.fn((event: MouseEvent) => {
        const prevented = event.defaultPrevented;
        event.preventDefault();
        return prevented;
      });
      element.addEventListener('click', inspect, { once: true });
      anchor.click();
      expect(inspect).toHaveReturnedWith(false);
      expect(anchor.classList.contains('session-notebook-link')).toBe(false);
      editor.dispose();
    }
  });

  it('arms a timestamp once, ignores key repeat and restores the entire link on undo', () => {
    const markdown = 'start [0:07](https://example.org/video?t=7)';
    const { element, key, input, write } = mount(markdown);
    key('Backspace');
    expect(element.querySelector('a.is-selected')).not.toBeNull();
    key('Backspace', { repeat: true });
    expect(write).not.toHaveBeenCalled();
    key('Backspace');
    expect(write).toHaveBeenCalledExactlyOnceWith('start ', markdown, 6, markdown.length, '');
    input('historyUndo');
    expect(element.querySelector('a')?.href).toBe('https://example.org/video?t=7');
  });

  it('inserts a delayed image at the new caret without replacing intervening edits', async () => {
    let finish!: (id: string) => void;
    const saved = new Promise<string>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(images, 'storeNotebookImage').mockReturnValue(saved);
    const { editor, clipboard, input, select, write, failure } = mount('abc');
    select(0, 2);
    clipboard('paste', '', [new File(['fixture'], 'x[1].png', { type: 'image/png' })]);
    input('insertText', 'new');
    finish('saved-image');
    await editor.flush();
    const link = '![x_1_.png](aiob-attachment:saved-image)';
    expect(write).toHaveBeenLastCalledWith('new' + link + 'c', 'newc', 3, 3, link);
    expect(failure).not.toHaveBeenCalled();
  });

  it('blocks flush after a failed image paste until dismissed, and detaches on disposal', async () => {
    vi.spyOn(images, 'storeNotebookImage').mockRejectedValue(new Error('storage full'));
    const { editor, failure, clipboard, write } = mount('keep');
    clipboard('paste', '', [new File(['x'], 'x.png', { type: 'image/png' })]);
    await expect(editor.flush()).rejects.toThrow('NOTEBOOK_PASTE_INCOMPLETE');
    expect(failure).toHaveBeenCalledOnce();
    editor.dismiss();
    await expect(editor.flush()).resolves.toBeUndefined();
    editor.dispose();
    clipboard('paste', 'late');
    expect(write).not.toHaveBeenCalled();
  });
});

it.each([
  { text: 'a👩🏽‍💻', options: {}, expected: 'a' },
  { text: 'a🇯🇵', options: {}, expected: 'a' },
  { text: 'first last', options: { altKey: true }, expected: 'first ' },
  { text: 'first last', options: { metaKey: true }, expected: '' }
])(
  'deletes one logical unit and restores it on undo $text $options',
  ({ text, options, expected }) => {
    const { element, key, editor } = mount(text);
    key('Backspace', options);
    expect(element.textContent).toBe(expected);
    key('z', { metaKey: true });
    expect(element.textContent).toBe(text);
    editor.dispose();
  }
);
