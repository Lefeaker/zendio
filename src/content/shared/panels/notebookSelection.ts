import { editorSelection, type NotebookSpan } from './notebookTimestampDeletion';

export interface NotebookPart extends NotebookSpan {
  node: Node;
  atomic: boolean;
}

export function selectionMap(editor: HTMLElement) {
  const ranges = new WeakMap<Node, NotebookPart>();
  const parts: NotebookPart[] = [];
  function add(node: Node, from: number, to: number, atomic = false) {
    const entry = { node, from, to, atomic };
    ranges.set(node, entry);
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
    const a = offset(sel.anchorNode, sel.anchorOffset, length);
    const b = offset(sel.focusNode, sel.focusOffset, length);
    const from = Math.min(a, b),
      to = Math.max(a, b);
    if (!sel.isCollapsed && from <= (parts[0]?.from ?? 0) && to >= (parts.at(-1)?.to ?? length))
      return { from: 0, to: length };
    return { from, to };
  }

  function place(position: number) {
    const part = parts.find((p) => p.to >= position) ?? parts.at(-1);
    if (!part) return;
    const sel = editorSelection(editor);
    const { node, from, to } = part;
    if (node.nodeType === Node.TEXT_NODE) {
      sel?.collapse(node, Math.max(0, Math.min(to - from, position - from)));
    } else if (node.parentNode) {
      const index = Array.from<Node>(node.parentNode.childNodes).indexOf(node);
      sel?.collapse(node.parentNode, index + (position >= to && node.nodeName !== 'BR' ? 1 : 0));
    }
  }
  return { add, read, place, parts };
}
