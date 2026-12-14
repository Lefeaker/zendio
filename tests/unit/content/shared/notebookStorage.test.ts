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

it('keeps handwritten text but removes frame controls outside the retention window', () => {
  const captures = Array.from({ length: 23 }, (_, i) => ({
    id: 'c' + i,
    kind: 'timestamp' as const,
    createdAt: 100 + i,
    timeSec: i,
    url: 'https://example.org?t=' + i,
    comment: 'caption-' + i
  }));
  const source = captures.map((c) => '\t![Screenshot](zendio-frame:' + c.id + ')').join('\n');
  const draft = buildVideoSessionDraftPayload({
    captures,
    commentDrafts: {},
    platform: 'youtube',
    canonicalUrl: 'https://example.org',
    videoTitle: 'video',
    videoId: 'a',
    videoUrl: 'https://example.org',
    retentionPolicy: { maxItemsPerPage: 20 },
    notebook: 'intro\n' + source + '\n\t![Screenshot](zendio-frame:unrelated)',
    notebookBase: source
  });
  expect(draft.captures).toHaveLength(20);
  expect(draft.notebookMeta?.limited).toEqual([20, 23]);
  expect(draft.notebook?.match(/zendio-frame:c\d+/gu)).toHaveLength(20);
  expect(draft.notebook).toContain('intro');
  expect(draft.notebook).toContain('zendio-frame:unrelated');
  expect(draft.notebookBase).not.toContain('zendio-frame:c0)');
  expect(draft.notebook).not.toContain('zendio-frame:c0)');
});
it('never appends the original page when a damaged delta cannot be decoded', async () => {
  const { notebookBody } = await import('@content/shared/panels/notebookDocument');
  const restored = restoreNotebook({ notebook: 'edited title', notebookBaseParts: [[0, 5000]] });
  expect(notebookBody('original title', restored)).toBe('edited title');
  expect(restored.notebookMeta?.detached).toBe(true);
});
it('persists a replacement independently when a legacy baseline cannot fit', () => {
  const text = 'b'.repeat(270 * 1024);
  const packed = storedNotebook({ notebookBase: 'a'.repeat(270 * 1024), notebook: text });
  expect(measureSessionDraftValueBytes(packed)).toBeLessThan(SESSION_DRAFT_MAX_ENVELOPE_BYTES);
  expect(restoreNotebook(packed)).toMatchObject({
    notebook: text,
    notebookMeta: { detached: true }
  });
});
