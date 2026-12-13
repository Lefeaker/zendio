export interface NotebookSpan {
  from: number;
  to: number;
}

export function editorSelection(editor: HTMLElement) {
  const root = editor.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
  return root.getSelection?.() ?? editor.ownerDocument.getSelection();
}

// Links are single inline objects. Arm one exact range, including for virtual keyboards.
export function timestampDeletion(editor: HTMLElement, remove: (range: NotebookSpan) => void) {
  let armed: HTMLAnchorElement | null = null;
  let target: NotebookSpan | undefined;
  function clear() {
    armed?.classList.remove('is-selected');
    armed = null;
    target = undefined;
  }
  function press(link: HTMLAnchorElement, range: NotebookSpan, repeat = false) {
    if (repeat) return;
    const selection = editorSelection(editor);
    if (armed === link) {
      clear();
      remove(range);
      return;
    }
    clear();
    armed = link;
    target = { from: range.from, to: range.to };
    link.classList.add('is-selected');
    const selected = editor.ownerDocument.createRange();
    selected.selectNodeContents(link);
    selection?.removeAllRanges();
    selection?.addRange(selected);
  }
  return {
    clear,
    press,
    confirm(repeat: boolean) {
      if (!target || !armed?.isConnected) return false;
      if (!repeat) {
        const selected = target;
        clear();
        remove(selected);
      }
      return true;
    }
  };
}
