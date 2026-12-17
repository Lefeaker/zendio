import { rebaseMark } from './notebookLabels';
import { rebaseInlineMarks } from './notebookInlineMarks';
import type { InlineMarks } from './notebookDocument';
import type { NotebookEdit } from './notebookFrames';
import { codeLines, linkedNotes } from './notebookSyntax';
// Reader exports keep definitions at the end. Project them into the editable
// text itself so that selection, paste and undo all follow the visible order.
const highlightRef = /==[ \t]*\[\^(\d+)\](?: {4}\[\]\(https?:\/\/[^\n]*\))?/gu;
const definition = /^\[\^(\d+)\]: /u;

export function noteBlocks(lines: string[], ids: Set<string>) {
  const blocks = new Map<string, { start: number; end: number; text: string }>();
  const code = codeLines(lines);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const id = !code.has(i) && definition.exec(line)?.[1];
    if (!id || !ids.has(id) || blocks.has(id)) continue;
    let end = i + 1;
    while (lines[end]?.startsWith('    ')) end++;
    blocks.set(id, { start: i, end, text: lines.slice(i, end).join('\n') });
    i = end - 1;
  }
  return blocks;
}

export function readerAnnotations(markdown: string, generated: string) {
  const lines = markdown.split('\n');
  const baseline = generated.split('\n');
  const ids = linkedNotes(lines, baseline);

  const notes = noteBlocks(lines, ids);
  const paired = new Set<string>();
  const splitParagraph = new Set<string>();
  const omit = new Set<number>();
  const code = codeLines(lines);
  const body = lines.map((line, index) => {
    if (code.has(index)) return line;
    return line.replace(highlightRef, (ref: string, id: string, offset: number) => {
      const note = notes.get(id);
      if (!note || note.start <= index || paired.has(id)) return ref;
      paired.add(id);
      if (lines[note.start - 1] === '') omit.add(note.start - 1);
      for (let n = note.start; n < note.end; n++) omit.add(n);
      const split = offset + ref.length < line.length;
      if (split) splitParagraph.add(id);
      return ref + '\n' + note.text + (split ? '\n' : '');
    });
  });
  return {
    text: body.filter((_, i) => !omit.has(i)).join('\n'),
    // Inline definitions and paragraph breaks occupy display positions
    // only. Translate an edit on article text before rebasing owned marks.
    bodyOffset(view: string, at: number, currentBase: string) {
      if (!paired.size) return at;
      const rows = view.split('\n');
      const linked = linkedNotes(rows, currentBase.split('\n'));
      const blocks = noteBlocks(rows, new Set([...paired].filter((id) => linked.has(id))));
      let start = 0;
      let removed = 0;
      for (let i = 0; i < rows.length && start <= at; i++) {
        const id = definition.exec(rows[i])?.[1];
        const block = id && blocks.get(id);
        if (block && block.start === i) {
          if (at <= start + block.text.length) return undefined;
          removed += block.text.length + 1 + Number(splitParagraph.has(id));
        }
        start += rows[i].length + 1;
      }
      return at - removed;
    },
    serialize(edited: string, currentBase?: string) {
      if (!paired.size) return edited;
      const rows = edited.split('\n');
      const linked = linkedNotes(rows, currentBase?.split('\n') ?? baseline);
      const blocks = noteBlocks(rows, new Set([...paired].filter((id) => linked.has(id))));
      if (!blocks.size) return edited;
      const tail: string[] = [];
      for (const [id, block] of Array.from(blocks).reverse()) {
        tail.unshift(block.text);
        rows.splice(block.start, block.end - block.start);
        if (splitParagraph.has(id) && block.start > 0 && block.start < rows.length)
          rows.splice(block.start - 1, 2, rows.slice(block.start - 1, block.start + 1).join(''));
      }
      return [rows.join('\n'), ...tail].join('\n\n');
    }
  };
}

// The editor displays definitions inline but persists them after the article.
// Keep span checkpoints on the same undo stack as the corresponding edit.
export function readerProjection(serialized: string, generated: string, inlineMarks?: InlineMarks) {
  const layout = readerAnnotations(serialized, generated);
  let undoMarks: InlineMarks | undefined;
  return {
    text: layout.text,
    checkpoint() {
      const saved = inlineMarks;
      return () => {
        undoMarks = saved;
      };
    },
    apply(markdown: string, previous: string, { before, from, to, value }: NotebookEdit) {
      const start = inlineMarks ? layout.bodyOffset(before, from, previous) : from;
      const base = rebaseMark(previous, before, from, to, value);
      const text = layout.serialize(markdown, base);
      if (inlineMarks) {
        const shift = start === undefined ? 0 : from - start;
        inlineMarks =
          undoMarks ??
          rebaseInlineMarks(inlineMarks, serialized, text, from - shift, to - shift, value);
        undoMarks = undefined;
        serialized = text;
      }
      return { base, text, inlineMarks };
    }
  };
}
