import { expect, it } from 'vitest';
import { restoreNotebook, storedNotebook } from '@content/shared/panels/notebookStorage';
import { buildReaderSessionDraftEnvelope } from '@content/reader/sessionDraftPayload';
import { buildVideoSessionDraftPayload } from '@content/video/sessionDrafts';
import {
  SESSION_DRAFT_MAX_ENVELOPE_BYTES,
  measureSessionDraftValueBytes
} from '@shared/sessionDrafts';

it('round trips multiple distant edits to a 270 KiB source under the existing limit', () => {
  const notebookBase = 'a'.repeat(270 * 1024);
  const note = {
    notebookBase,
    notebook: '新' + notebookBase.slice(1, 150000) + '🙂' + notebookBase.slice(150001) + '!',
    notebookFootnotes: ['a']
  };
  const reader = buildReaderSessionDraftEnvelope({
    ...note,
    draftId: 'draft',
    createdAt: 10,
    pageUrl: 'https://example.com',
    pageTitle: 'Article',
    status: 'restorable',
    highlights: [],
    commentDrafts: {}
  });
  if (!reader) throw new Error('No draft');
  expect(measureSessionDraftValueBytes(reader)).toBeLessThan(SESSION_DRAFT_MAX_ENVELOPE_BYTES);
  const video = buildVideoSessionDraftPayload({
    ...note,
    captures: [],
    commentDrafts: {},
    platform: 'unknown',
    videoId: null,
    videoUrl: 'https://example.com',
    canonicalUrl: 'https://example.com',
    videoTitle: 'video'
  });
  for (const stored of [reader.payload, video]) {
    expect(stored.notebook).toBe(note.notebook);
    expect(stored.notebookBase).toBeUndefined();
    expect(restoreNotebook(stored)).toEqual(note);
  }
});
it('preserves old append-only, full and intentionally emptied drafts', () => {
  for (const note of [
    { notebook: 'notes' },
    { notebook: '', notebookBase: 'source' },
    { notebook: 'edit', notebookBase: 'before' }
  ]) {
    expect(restoreNotebook(storedNotebook(note))).toEqual(note);
  }
});
