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

it('keeps an unresolved paste error independent from retention metadata', () => {
  const { notebookMeta } = restoreNotebook({
    notebook: 'ok',
    notebookBase: '',
    notebookMeta: { pasteFailed: true, limited: [-1, 5] }
  });
  expect(notebookMeta?.pasteFailed).toBe(true);
  expect(notebookMeta?.limited).toBeUndefined();
});
it('removes moved slots for dropped frames but preserves literal examples', () => {
  const slot = '![Screenshot](zendio-frame:old)';
  const stored = storedNotebook(
    { notebook: 'moved ' + slot + '\n~~~\n' + slot + '\n~~~', notebookBase: 'original\n\t' + slot },
    20,
    21,
    ['old']
  );
  expect(stored.notebook).toBe('moved \n~~~\n' + slot + '\n~~~');
  expect(restoreNotebook(stored).notebookBase).toBe('original');
});
it('reconnects a detached draft after a fresh edit without reimporting old text', async () => {
  const { notebookBody, notebookModel } = await import('@content/shared/panels/notebookDocument');
  const state: { notebook: string; notebookBase: string; notebookMeta?: { detached?: true } } = {
    notebook: 'old words',
    notebookBase: '',
    notebookMeta: { detached: true }
  };
  const model = notebookModel(
    state,
    () => Promise.resolve('baseline'),
    () => Promise.resolve()
  );
  await model.write('new words', 'baseline');
  expect(notebookBody('baseline\nnew selection', state)).toBe('new words\n\nnew selection');
});

it.each([-1, 0, 1])(
  'validates the full UTF-8 envelope with mark and attachment metadata at 512 KiB plus %i byte(s)',
  async (delta) => {
    const { SessionDraftEnvelopeSchema } = await import('@shared/sessionDrafts');
    const prefix = '==水🌊==\n![diagram](aiob-attachment:ai-image-' + 'a'.repeat(64) + ')\n';
    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'edge',
      createdAt: 1,
      now: 2,
      pageUrl: 'https://example.org/budget',
      pageTitle: 'Field',
      status: 'restorable',
      highlights: [],
      commentDrafts: {},
      notebook: prefix,
      notebookBase: 'source',
      notebookMeta: { reader: true, inlineMarks: [['a', 0]] }
    });
    if (!envelope) throw new Error('Missing envelope');
    const record = { ...envelope, revision: 1 };
    const size = SESSION_DRAFT_MAX_ENVELOPE_BYTES + delta;
    const notebook = prefix + 'x'.repeat(size - measureSessionDraftValueBytes(record));
    const candidate = { ...record, payload: { ...record.payload, notebook } };
    expect(new TextEncoder().encode(JSON.stringify(candidate)).length).toBe(size);
    const result = SessionDraftEnvelopeSchema.safeParse(JSON.parse(JSON.stringify(candidate)));
    expect(result.success).toBe(delta <= 0);
    if (result.success) {
      expect(restoreNotebook(result.data.payload)).toMatchObject({
        notebook,
        notebookMeta: { inlineMarks: [['a', 0]] }
      });
    } else
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        'SESSION_DRAFT_PAYLOAD_TOO_LARGE'
      );
  }
);
