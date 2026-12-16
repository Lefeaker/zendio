import { editorSelection, type NotebookSpan } from './notebookTimestampDeletion';

export interface NotebookPart extends NotebookSpan {
  node: Node;
  atomic: boolean;
}

export function selectionMap(editor: HTMLElement) {
  const ranges = new WeakMap<Node, NotebookPart>();
  const parts: NotebookPart[] = [];
  const entries: NotebookPart[] = [];
  // Chromium normalizes an after-element caret to the last character INSIDE
  // the span before the next input. Preserve the source boundary we placed.
  let afterStyle: NotebookPart | undefined;
  function releaseCaret() {
    afterStyle = undefined;
  }
  function add(node: Node, from: number, to: number, atomic = false) {
    const entry = { node, from, to, atomic };
    ranges.set(node, entry);
    entries.push(entry);
    if (
      atomic ||
      node.nodeType === Node.TEXT_NODE ||
      node.nodeName === 'BR' ||
      (node instanceof HTMLElement && node.matches('strong,em,mark,del,code'))
    )
      parts.push(entry);
  }

  function offset(node: Node | null, index: number, fallback: number) {
    if (!node || !editor.contains(node)) return fallback;
    const item = ranges.get(node);
    if (!item) return fallback;
    if (node.nodeType === Node.TEXT_NODE) return item.from + index;
    if (item.atomic) return index ? item.to : item.from;
    const child = node.childNodes[index];
    if (child) return ranges.get(child)?.from ?? item.from;
    return item.to;
  }

  function read(length: number): NotebookSpan {
    const sel = editorSelection(editor);
    if (!sel || !sel.rangeCount) return { from: length, to: length };
    if (
      sel.isCollapsed &&
      afterStyle &&
      sel.anchorNode === afterStyle.node.lastChild &&
      sel.anchorOffset === sel.anchorNode?.textContent?.length
    ) {
      return { from: afterStyle.to, to: afterStyle.to };
    }
    const a = offset(sel.anchorNode, sel.anchorOffset, length);
    const b = offset(sel.focusNode, sel.focusOffset, length);
    const from = Math.min(a, b),
      to = Math.max(a, b);
    // Text inside a styled span ends before its closing Markdown delimiter.
    const last = parts.at(-1);
    const visibleEnd =
      last?.node instanceof HTMLElement && !last.atomic && last.node.firstChild
        ? ranges.get(last.node.firstChild)?.to
        : last?.to;
    if (!sel.isCollapsed && from <= (parts[0]?.from ?? 0) && to >= (visibleEnd ?? length))
      return { from: 0, to: length };
    return { from, to };
  }

  function place(position: number) {
    releaseCaret();
    const part = parts.find((p) => p.to >= position) ?? parts.at(-1);
    if (!part) return;
    const sel = editorSelection(editor);
    const { node, from, to } = part;
    if (node.nodeType === Node.TEXT_NODE) {
      sel?.collapse(node, Math.max(0, Math.min(to - from, position - from)));
    } else if (node.parentNode) {
      if (
        !part.atomic &&
        node instanceof HTMLElement &&
        node.matches('strong,em,mark,del,code') &&
        position === to
      )
        afterStyle = part;
      const index = Array.from<Node>(node.parentNode.childNodes).indexOf(node);
      sel?.collapse(node.parentNode, index + (position >= to && node.nodeName !== 'BR' ? 1 : 0));
    }
  }
  // A plain text edit cannot change block structure. Keep the surrounding
  // nodes, including attachment controls and their live selection offsets.
  function editText(from: number, to: number, value: string, source: string) {
    const part = parts.find(
      (p) => p.node.nodeType === Node.TEXT_NODE && p.from <= from && p.to >= to
    );
    if (!part || !(part.node instanceof Text)) return false;
    const node = part.node;
    if (node.data !== source.slice(part.from, part.to)) return false;
    const parent = node.parentElement;
    if (
      !parent?.matches('.notebook-line') ||
      parent.childNodes.length !== 1 ||
      parent.classList.length !== 1
    )
      return false;
    const next = node.data.slice(0, from - part.from) + value + node.data.slice(to - part.from);
    if (!next || /[\r\n]/u.test(next) || next.includes('](')) return false;
    // Hyphens and punctuation inside prose do not change its block type.
    // Reparse only if the edit can introduce markup or change a block prefix.
    if (
      /[*_`~=[\]]/u.test(value) ||
      /[*_`~=[\]]/u.test(node.data.slice(from - part.from, to - part.from))
    )
      return false;
    if (/^(?:#{1,6} |[-+*] |\d+\. |>|\s*```)/u.test(next)) return false;
    const delta = value.length - (to - from);
    node.replaceData(from - part.from, to - from, value);
    for (const entry of entries) {
      if (entry.node === node || entry.node === parent || entry.node === editor) entry.to += delta;
      else if (entry.from >= to) {
        entry.from += delta;
        entry.to += delta;
      }
    }
    return true;
  }
  function placeVisible(at: number) {
    place(at);
    const selection = editorSelection(editor);
    if (!selection?.rangeCount) return;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    const bounds = editor.getBoundingClientRect();
    if (rect.height && rect.bottom > bounds.bottom)
      editor.scrollTop += rect.bottom - bounds.bottom + 10;
    if (rect.height && rect.top < bounds.top) editor.scrollTop -= bounds.top - rect.top + 10;
  }
  return {
    placeVisible,
    add,
    read,
    place,
    parts,
    editText,
    releaseCaret,
    rangeOf: (node: Node) => ranges.get(node)
  };
}
