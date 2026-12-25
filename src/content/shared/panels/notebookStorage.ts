import {
  textRangeEncoder,
  expandTextRanges,
  type Fragment
} from '@shared/sessionDrafts/textRanges';
import { notebookPayloadSchema } from '@shared/sessionDrafts/notebook';
import { SESSION_DRAFT_MAX_ENVELOPE_BYTES } from '@shared/sessionDrafts/types';
import { frameToken, replaceFrameSlots } from './notebookFrames';
import { notebookFields, type NotebookDraft } from './notebookDocument';

// Encode the generated baseline relative to this revision's Markdown.
// Recovering a draft requires neither a separate dictionary nor page access.
export function storedNotebook(
  draft: NotebookDraft,
  kept = 0,
  total = 0,
  droppedFrameIds?: string[]
) {
  const fields = notebookFields(draft);
  if (kept < total && fields.notebook !== undefined) {
    fields.notebookMeta = { ...fields.notebookMeta, limited: [kept, total] };
    if (droppedFrameIds?.length) {
      const dropped = new Set(droppedFrameIds.map(frameToken));
      const trim = (text: string) =>
        replaceFrameSlots(text, (slot) => (dropped.has(slot) ? '' : undefined));
      fields.notebook = trim(fields.notebook);
      if (fields.notebookBase) fields.notebookBase = trim(fields.notebookBase);
    }
  }
  if (!('notebookBase' in fields)) return fields;
  const { notebook, notebookBase, ...other } = fields;
  if (!notebookBase || notebookBase.length < 8192 || notebook === undefined) return fields;
  const parts =
    notebookBase.length <= 2 * 1024 * 1024 && notebook
      ? textRangeEncoder(notebook)(notebookBase)
      : undefined;
  const packed =
    parts && JSON.stringify(parts).length < notebookBase.length
      ? { notebook, notebookBaseParts: parts, ...other }
      : fields;
  // Never strand a small user replacement behind a large, non-overlapping
  // generated baseline. The edited body remains authoritative after restore.
  if (
    // Each UTF-16 unit needs at least one UTF-8 byte, even across surrogate pairs.
    notebook.length < SESSION_DRAFT_MAX_ENVELOPE_BYTES &&
    new TextEncoder().encode(JSON.stringify(packed)).length > SESSION_DRAFT_MAX_ENVELOPE_BYTES &&
    new TextEncoder().encode(notebook).length < SESSION_DRAFT_MAX_ENVELOPE_BYTES
  )
    return {
      notebook,
      notebookBase: '',
      notebookMeta: { ...other.notebookMeta, detached: true as const }
    };
  return packed;
}

export function restoreNotebook(
  draft: NotebookDraft & { notebookBaseParts?: Fragment[] | undefined }
) {
  const parsed = notebookPayloadSchema.safeParse(draft);
  if (!parsed.success)
    return typeof draft.notebook === 'string'
      ? notebookFields({
          notebook: draft.notebook,
          notebookBase: '',
          notebookMeta: { detached: true }
        })
      : notebookFields({});
  if (draft.notebookBase !== undefined && parsed.data.notebookBase === undefined)
    return notebookFields({
      notebook: parsed.data.notebook,
      notebookBase: '',
      notebookMeta: { ...parsed.data.notebookMeta, detached: true }
    });
  draft = parsed.data;
  const { notebook, notebookBaseParts: parts } = parsed.data;
  if (typeof notebook !== 'string' || draft.notebookBase !== undefined || !Array.isArray(parts))
    return notebookFields(draft);
  const decoded = expandTextRanges(parts, notebook, 2 * 1024 * 1024);
  // Corrupt metadata must not discard the user's text or turn it into an appended note.
  if (decoded === undefined)
    return notebookFields({
      notebook,
      notebookBase: '',
      notebookMeta: { ...draft.notebookMeta, detached: true }
    });
  return notebookFields({ ...draft, notebookBase: decoded });
}
