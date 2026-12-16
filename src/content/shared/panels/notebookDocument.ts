import { reconcileInlineMarks } from './notebookInlineMarks';
import { notebookRows, type NotebookEdit } from './notebookFrames';
import type { NotebookMeta } from '@shared/sessionDrafts/notebook';
import { numberClippings } from './notebookLabels';
import { protectNotebookLines } from './notebookSyntax';
import {
  clearDeletedInlineMarks,
  attachInlineNote,
  notebookLineKey,
  reconcileNotebookIdentities
} from './notebookIdentity';
export type InlineMarks = NonNullable<NotebookMeta['inlineMarks']>;
export type NotebookSource =
  | string
  | {
      body: string;
      ids: string[];
      base?: string;
      highlightIds?: string[];
      inlineMarks?: InlineMarks;
    };
/** An absent base denotes pre-editor drafts, where notebook was an appended note. */
export interface NotebookDraft {
  notebookMeta?: NotebookMeta | undefined;
  notebookFootnotes?: string[] | undefined;
  notebook?: string | undefined;
  notebookBase?: string | undefined;
}

export function notebookFields({
  notebook,
  notebookBase,
  notebookFootnotes,
  notebookMeta
}: NotebookDraft): {
  notebookMeta?: NotebookMeta;
  notebook?: string;
  notebookBase?: string;
  notebookFootnotes?: string[];
} {
  if (typeof notebook !== 'string') notebook = '';
  if (!Array.isArray(notebookFootnotes) || !notebookFootnotes.every((id) => typeof id === 'string'))
    notebookFootnotes = undefined;
  const flags = notebookMeta ? { notebookMeta } : {};
  if (typeof notebookBase === 'string')
    return {
      ...flags,
      notebook,
      notebookBase,
      ...(notebookFootnotes?.length ? { notebookFootnotes } : {})
    };
  return notebook ? { ...flags, notebook } : flags;
}

export function splitMarkdown(markdown: string) {
  const end = markdown.startsWith('---\n') ? markdown.indexOf('\n---\n', 3) : -1;
  if (end < 0) return { prefix: '', body: markdown };
  const boundary = end + 5 + Number(markdown[end + 5] === '\n');
  return { prefix: markdown.slice(0, boundary), body: markdown.slice(boundary) };
}

function indexLines(
  lines: string[],
  normalize: (line: string, next?: string) => string = (line) => line
) {
  const index = new Map<string, number[]>();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line === undefined) continue;
    const label = normalize(line, lines[i + 1]);
    const positions = index.get(label) ?? [];
    positions.push(i);
    index.set(label, positions);
  }
  return index;
}

// Keep edits to the body. Apply new list items and updates to unedited lines only.
// Equal lines are consumed in order, so repeated clippings remain distinct.
export function notebookBody(
  source: string,
  draft: NotebookDraft,
  ids?: string[],
  highlightIds?: string[]
) {
  const aligned = numberClippings(source, draft, ids);
  return mergeNotebook(aligned.source, draft, aligned.ids, highlightIds);
}

export function mergeNotebook(
  source: string,
  draft: NotebookDraft,
  ids?: string[],
  highlightIds?: string[],
  positions?: InlineMarks
) {
  const { notebook: edited = '', notebookBase: previous } = draft;
  if (draft.notebookMeta?.detached) return edited;
  if (previous === undefined) return [source, edited].filter(Boolean).join('\n\n');
  if (
    previous === source &&
    (!ids ||
      !draft.notebookFootnotes ||
      JSON.stringify(ids) === JSON.stringify(draft.notebookFootnotes))
  )
    return edited;
  if (source === edited) return edited;
  if (previous === edited) return source;
  if (!previous) return [edited, source].filter(Boolean).join('\n\n');
  const old = notebookRows(previous).filter(Boolean);
  const lines = notebookRows(edited, old);
  const next = notebookRows(source).filter(Boolean);
  const tracked = draft.notebookMeta?.inlineMarks;
  const originalLines = tracked ? lines.slice() : lines;
  const restoreProtected = protectNotebookLines(lines, old);
  const updatePositions =
    tracked && highlightIds
      ? reconcileInlineMarks(
          lines,
          originalLines,
          tracked,
          highlightIds,
          draft.notebookFootnotes,
          ids,
          positions
        )
      : undefined;
  if (draft.notebookMeta?.reader && !updatePositions)
    clearDeletedInlineMarks(lines, old, next, draft.notebookFootnotes, ids);
  const linked = reconcileNotebookIdentities(old, next, lines, draft.notebookFootnotes, ids);
  const seen = new Set<number>();
  const sourceIndex = indexLines(old, notebookLineKey);
  const bodyIndex = indexLines(lines);
  const additions: string[] = [];
  const locations = old.map((line, n) => {
    if (!line) return -1;
    const slot = old[n + 1];
    if (
      slot?.startsWith('\t![Screenshot](zendio-frame:') &&
      !line.startsWith('## ') &&
      !line.startsWith('\t![Screenshot]')
    ) {
      const at = bodyIndex.get(slot)?.at(-1);
      if (at !== undefined) return lines[at - 1] === line ? at - 1 : -1;
    }
    return bodyIndex.get(line)?.pop() ?? -1;
  });
  for (const [n, line] of next.entries()) {
    const pos = sourceIndex.get(notebookLineKey(line, next[n + 1]))?.pop() ?? -1;
    if (pos < 0) {
      additions.push(line);
      continue;
    }
    seen.add(pos);
    const i = locations[pos] ?? -1;
    if (i >= 0) lines[i] = line;
    else if (!tracked && old[pos] !== line) attachInlineNote(lines, old[pos], line);
  }
  const removed = old.flatMap((line, i) => (seen.has(i) ? [] : [line]));
  const updating = !linked && removed.length === additions.length;
  let cursor = 0;
  for (const [i, index] of locations.entries()) {
    if (seen.has(i)) continue;
    const replacement = updating ? additions[cursor++] : undefined;
    if (index < 0) continue;
    lines[index] = replacement ?? '';
  }
  restoreProtected();
  const present = updatePositions?.();
  if (present && ids) {
    // An invalidated span cannot confer ownership on a handwritten copy.
    // Keep newly annotated unlocated excerpts with their source and definition.
    for (const line of next) {
      const n = /^- ==.+?==[ \t]*\[\^(\d+)\] {4}\[\]\(/u.exec(line)?.[1];
      const id = n && ids[Number(n) - 1];
      if (
        id &&
        !present.has(id) &&
        !draft.notebookFootnotes?.includes(id) &&
        !additions.includes(line) &&
        !lines.includes(line)
      )
        additions.unshift(line);
    }
  }
  const extra = additions
    .slice(cursor)
    .join('\n\n')
    .replace(/\n\n\t!\[Screenshot\]\(zendio-frame:/gu, '\n\t![Screenshot](zendio-frame:');
  return [lines.join('\n').trimEnd(), extra].filter(Boolean).join('\n\n');
}

export function notebookModel(
  state: {
    notebookMeta?: NotebookMeta | undefined;
    flushNotebook?: (() => Promise<boolean>) | undefined;
    notebookFootnotes?: string[] | undefined;
    notebook: string;
    notebookBase: string | undefined;
  },
  source: () => Promise<NotebookSource>,
  changed: () => Promise<void>,
  project?: (text: string, base: string, ids: string[], edit?: NotebookEdit) => string
) {
  return {
    bindFlush(flush: () => Promise<boolean>) {
      state.flushNotebook = flush;
      return () => {
        if (state.flushNotebook === flush) state.flushNotebook = undefined;
      };
    },
    async setPasteFailure(failed: boolean) {
      const meta = { ...state.notebookMeta };
      if (failed) meta.pasteFailed = true;
      else delete meta.pasteFailed;
      state.notebookMeta = Object.keys(meta).length ? meta : undefined;
      await changed();
    },
    read: () => notebookFields(state),
    source,
    write(
      notebook: string,
      notebookBase: string,
      ids?: string[],
      inlineMarks?: InlineMarks,
      edit?: NotebookEdit
    ) {
      if (inlineMarks) state.notebookMeta = { ...state.notebookMeta, inlineMarks };
      if (state.notebookMeta?.detached) {
        const meta = { ...state.notebookMeta };
        delete meta.detached;
        state.notebookMeta = Object.keys(meta).length ? meta : undefined;
      }
      state.notebookFootnotes = ids;
      state.notebook = notebook;
      state.notebookBase = project?.(notebook, notebookBase, ids ?? [], edit) ?? notebookBase;
      return changed();
    }
  };
}

export function prepareNotebook(snapshot: NotebookSource, note: NotebookDraft) {
  const reader = typeof snapshot === 'string' ? undefined : snapshot;
  const { source, ids } =
    typeof snapshot === 'string'
      ? { source: snapshot, ids: undefined }
      : numberClippings(snapshot.body, note, snapshot.ids);
  const inlineMarks = (reader?.inlineMarks ?? note.notebookMeta?.inlineMarks)?.slice();
  const body =
    note.notebookBase !== undefined && reader?.base !== undefined
      ? (note.notebook ?? '')
      : mergeNotebook(source, note, ids, reader?.highlightIds, inlineMarks);
  return { body, source: { body: source, ids, base: reader?.base, inlineMarks } };
}
