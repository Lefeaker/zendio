/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildReaderSessionDraftEnvelope,
  loadLatestReaderSessionDraft,
  loadLatestReaderSessionDraftResult,
  restoreReaderSessionDraftHighlights
} from '@content/reader/sessionDrafts';
import {
  ReaderHighlightManager,
  type ReaderHighlightRecord
} from '@content/reader/services/highlightManager';
import {
  FREE_SESSION_DRAFT_MAX_ITEMS_PER_PAGE,
  createSessionDraftStorageKey,
  normalizeSessionDraftStoredValue
} from '@shared/sessionDrafts';
import { createSessionDraftRepository } from '@content/sessionDrafts';
import type { StorageAreaService, StorageValueMap } from '@platform/interfaces/storage';
import { createSessionDraftStore } from '../../../../src/background/services/sessionDraftStore';
import { handleSessionDraftMessage } from '../../../../src/background/listeners/sessionDraftMessages';
import { configureSessionDraftRuntimeMessenger } from '../../../../src/content/sessionDrafts/sessionDraftTabContext';

type EnumerableTestStorage = StorageAreaService & {
  getAll(): Promise<StorageValueMap>;
};

function createDraftFixture(): EnumerableTestStorage {
  const values = new Map<string, StorageValueMap[string]>();
  const storage: EnumerableTestStorage = {
    get: <T>(key: string) => Promise.resolve(values.get(key) as T | undefined),
    getMany: <T>(keys: string[]) =>
      Promise.resolve(
        Object.fromEntries(keys.map((key) => [key, values.get(key) as T | undefined]))
      ),
    getAll: () => Promise.resolve(Object.fromEntries(values)),
    set: <T>(key: string, value: T) => {
      values.set(key, value);
      return Promise.resolve();
    },
    setMany: <T>(entries: Record<string, T>) => {
      for (const [key, value] of Object.entries(entries)) values.set(key, value);
      return Promise.resolve();
    },
    remove: (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key);
      return Promise.resolve();
    },
    clear: () => {
      values.clear();
      return Promise.resolve();
    },
    watchKey: () => () => undefined,
    watchAll: () => () => undefined
  };
  const created = createSessionDraftStore(storage, {
    ownerLivenessProbe: () => Promise.resolve('inactive'),
    createLeaseId: () => 'reader-test-lease'
  });
  if (!created.ok) throw new Error(created.code);
  configureSessionDraftRuntimeMessenger((message) =>
    handleSessionDraftMessage(created.store, normalizeSessionDraftStoredValue(message), {
      tabId: 8,
      frameId: 0
    }).then((result) => result as never)
  );
  return storage;
}

function createHighlightRecord(
  overrides: Partial<ReaderHighlightRecord> = {}
): ReaderHighlightRecord {
  const wrapper = document.createElement('mark');
  wrapper.className = 'aiob-reader-highlight';
  wrapper.dataset.readerHighlightId = overrides.id ?? 'saved-1';
  wrapper.textContent = overrides.selectedText ?? 'Saved highlight';
  return {
    id: overrides.id ?? 'saved-1',
    selectedHtml: overrides.selectedHtml ?? '<mark>Saved highlight</mark>',
    selectedText: overrides.selectedText ?? 'Saved highlight',
    comment: overrides.comment ?? '',
    fragmentUrl: overrides.fragmentUrl ?? '#saved-1',
    wrapper,
    wrapperSegments: overrides.wrapperSegments ?? [wrapper],
    createdAt: overrides.createdAt ?? 25
  };
}

describe('readerSessionDrafts', () => {
  it.each<'unknown' | 'saved'>(['unknown', 'saved'])(
    'loads the Reader content and %s marker despite corrupt optional progress',
    async (outcome) => {
      const storage = createDraftFixture();
      const repository = createSessionDraftRepository(storage);
      const marker = {
        operationId: 'op_corrupt1',
        snapshotId: 'a'.repeat(64),
        outcome,
        startedAt: 1
      };
      const envelope = buildReaderSessionDraftEnvelope({
        draftId: 'reader-progress',
        createdAt: Date.now(),
        now: Date.now(),
        pageUrl: 'https://example.com/article',
        pageTitle: 'Preserved',
        highlights: [createHighlightRecord({ comment: 'Keep this note' })],
        commentDrafts: {},
        status: 'restorable',
        exportAttempt: marker
      });
      if (!envelope) throw new Error('Missing Reader envelope');
      const saved = await repository.save(envelope);
      const key = createSessionDraftStorageKey(saved);
      await storage.set(key, {
        ...saved,
        payload: {
          ...saved.payload,
          exportAttempt: { ...marker, attachmentProgress: { total: 51 } }
        }
      });
      const loaded = await loadLatestReaderSessionDraft(repository, 'https://example.com/article');
      expect(loaded?.payload.exportAttempt).toEqual(marker);
      expect(loaded?.payload.highlights[0]?.comment).toBe('Keep this note');
      expect(loaded?.storageKey).toBe(key);
    }
  );
  afterEach(() => configureSessionDraftRuntimeMessenger(null));

  it('builds and loads a persisted reader draft with destination and comment drafts', async () => {
    const repository = createSessionDraftRepository(createDraftFixture());
    const now = Date.now();
    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-1',
      createdAt: now - 10,
      now,
      pageUrl: 'https://example.com/article',
      pageTitle: 'Saved article',
      destination: { kind: 'downloads' },
      highlights: [
        createHighlightRecord({
          id: 'saved-1',
          selectedText: 'Saved highlight',
          comment: 'saved comment',
          createdAt: 30
        })
      ],
      commentDrafts: {
        'saved-1': 'draft note'
      },
      status: 'restorable'
    });

    expect(envelope).not.toBeNull();
    if (!envelope) {
      throw new Error('expected reader session envelope');
    }

    const saved = await repository.save(envelope);
    const unrelated = await loadLatestReaderSessionDraftResult(
      repository,
      'https://example.com/other',
      { ...envelope, revision: saved.revision }
    );
    expect(unrelated.status).toBe('none');
    const loadedDraft = await loadLatestReaderSessionDraft(
      repository,
      'https://example.com/article'
    );
    expect(loadedDraft).not.toBeNull();
    expect(loadedDraft?.storageKey).toContain('reader-draft-1');
    expect(loadedDraft?.payload).toMatchObject({
      mode: 'reader',
      url: 'https://example.com/article',
      title: 'Saved article',
      destination: { kind: 'downloads' },
      commentDrafts: {
        'saved-1': 'draft note'
      }
    });
  });

  it('reports invalid persisted reader drafts with aggregate counts and removes the candidate', async () => {
    const storage = createDraftFixture();
    const repository = createSessionDraftRepository(storage);
    const now = Date.now();
    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-invalid',
      createdAt: now - 10,
      now,
      pageUrl: 'https://example.com/article',
      pageTitle: 'Broken article',
      destination: { kind: 'downloads' },
      highlights: [
        createHighlightRecord({
          id: 'saved-1',
          selectedText: 'Saved highlight',
          comment: 'saved comment',
          createdAt: 30
        })
      ],
      commentDrafts: {
        'saved-1': 'draft note'
      },
      status: 'restorable'
    });

    expect(envelope).not.toBeNull();
    if (!envelope) {
      throw new Error('expected invalid reader session envelope');
    }

    await repository.save(envelope);
    const loadedDraft = await loadLatestReaderSessionDraft(
      repository,
      'https://example.com/article'
    );
    if (!loadedDraft) {
      throw new Error('expected persisted reader draft');
    }
    await storage.set(loadedDraft.storageKey, {
      ...envelope,
      payload: {
        ...envelope.payload,
        commentDrafts: []
      }
    });

    const result = await loadLatestReaderSessionDraftResult(
      repository,
      'https://example.com/article'
    );

    expect(result).toMatchObject({
      status: 'invalid_removed',
      highlightCount: 1,
      cleanup: 'removed'
    });
    await expect(
      repository.loadLatest('reader', 'https://example.com/article')
    ).resolves.toBeNull();
    await expect(
      loadLatestReaderSessionDraft(repository, 'https://example.com/article')
    ).resolves.toBeNull();
  });

  it('returns null instead of creating an empty durable reader draft', () => {
    expect(
      buildReaderSessionDraftEnvelope({
        draftId: 'reader-draft-empty',
        createdAt: 10,
        now: 20,
        pageUrl: 'https://example.com/article',
        pageTitle: 'Empty article',
        highlights: [],
        commentDrafts: {},
        status: 'active'
      })
    ).toBeNull();
  });

  it.each([
    { times: [4, 4, 4, 4], policy: { maxItemsPerPage: 2 }, kept: [2, 3] },
    { times: [4, 3, 3, 1], policy: 2, kept: [0, 2] },
    { times: [1, 4, 2, 3], policy: 3, kept: [1, 2, 3] },
    { times: [4, 3, 2, 1], policy: { maxItemsPerPage: null }, kept: [0, 1, 2, 3] },
    { times: [4, 3, 2, 1], policy: 0, kept: [0, 1, 2, 3] }
  ])(
    'keeps highlight order, edits and notebook limits for $times with $policy',
    ({ times, policy, kept }) => {
      const highlights = times.map((createdAt, i) =>
        createHighlightRecord({ id: 'h' + i, createdAt, comment: 'saved-' + i })
      );
      const envelope = buildReaderSessionDraftEnvelope({
        draftId: 'reader-retention',
        createdAt: 1,
        now: 5,
        pageUrl: 'https://example.com/article',
        pageTitle: 'Reader',
        highlights,
        commentDrafts: Object.fromEntries(highlights.map(({ id }) => [id, 'pending-' + id])),
        retentionPolicy: policy,
        notebook: 'edited',
        status: 'active'
      });
      const payload = envelope?.payload;
      expect(payload?.highlights?.map(({ id, comment }) => [id, comment])).toEqual(
        kept.map((i) => ['h' + i, 'saved-' + i])
      );
      expect(payload?.commentDrafts).toEqual(
        Object.fromEntries(kept.map((i) => ['h' + i, 'pending-h' + i]))
      );
      expect(payload?.notebookMeta?.limited).toEqual(
        kept.length < times.length ? [kept.length, times.length] : undefined
      );
      expect(highlights.map(({ createdAt }) => createdAt)).toEqual(times);
    }
  );

  it('persists only the newest Free highlight window and filters comment drafts', () => {
    const highlights = Array.from({ length: 25 }, (_, index) =>
      createHighlightRecord({
        id: `highlight-${index}`,
        selectedText: `Highlight ${index}`,
        selectedHtml: `<mark>Highlight ${index}</mark>`,
        comment: `saved comment ${index}`,
        createdAt: 1_000 + index
      })
    );
    const commentDrafts = Object.fromEntries(
      highlights.map((highlight) => [highlight.id, `draft for ${highlight.id}`])
    );

    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-cap',
      createdAt: 900,
      now: 2_000,
      pageUrl: 'https://example.com/article/free-cap',
      pageTitle: 'Article with many highlights',
      highlights,
      commentDrafts,
      status: 'active'
    });

    expect(envelope).not.toBeNull();
    if (!envelope) {
      throw new Error('expected reader session envelope');
    }
    const retainedHighlights = envelope.payload.highlights ?? [];
    const retainedCommentDrafts = envelope.payload.commentDrafts ?? {};
    expect(retainedHighlights).toHaveLength(FREE_SESSION_DRAFT_MAX_ITEMS_PER_PAGE);
    expect(retainedHighlights.map((highlight) => highlight.id)).toEqual(
      Array.from(
        { length: FREE_SESSION_DRAFT_MAX_ITEMS_PER_PAGE },
        (_, index) => `highlight-${index + 5}`
      )
    );
    expect(Object.keys(retainedCommentDrafts)).toEqual(
      retainedHighlights.map((highlight) => highlight.id)
    );
    expect(highlights).toHaveLength(25);
  });

  it('honors an injected generic null item cap without durable binary payloads', () => {
    const highlights = Array.from({ length: 25 }, (_, index) =>
      createHighlightRecord({
        id: `highlight-${index}`,
        selectedText: `Highlight ${index}`,
        selectedHtml: `<mark>Highlight ${index}</mark>`,
        comment: `saved comment ${index}`,
        createdAt: 1_000 + index
      })
    );
    const commentDraftEntries: Array<[string, string]> = [
      ...highlights.map((highlight): [string, string] => [
        highlight.id,
        `draft for ${highlight.id}`
      ]),
      ['orphan-highlight', 'should be filtered']
    ];
    const commentDrafts = Object.fromEntries(commentDraftEntries);

    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-null-cap',
      createdAt: 900,
      now: 2_000,
      pageUrl: 'https://example.com/article/null-cap',
      pageTitle: 'Article with generic null cap',
      highlights,
      commentDrafts,
      retentionPolicy: {
        retentionMs: 96 * 60 * 60 * 1000,
        maxRestorablePages: null,
        maxItemsPerPage: null
      },
      status: 'active'
    });

    expect(envelope).not.toBeNull();
    if (!envelope) {
      throw new Error('expected reader session envelope');
    }
    expect(envelope.payload.highlights).toHaveLength(25);
    expect(Object.keys(envelope.payload.commentDrafts ?? {})).toEqual(
      highlights.map((highlight) => highlight.id)
    );
    const serializedEnvelope = JSON.stringify(envelope);
    expect(serializedEnvelope).not.toContain('data:image/');
    expect(serializedEnvelope).not.toContain('ArrayBuffer');
    expect(serializedEnvelope).not.toContain('Blob');
  });

  it('recreates live highlight ranges when the saved text still exists in the document', () => {
    document.body.innerHTML = '<article><p>Alpha Beta Gamma</p></article>';
    const createHighlight = vi.fn(
      (options: {
        id: string;
        range: Range;
        selectedHtml: string;
        selectedText: string;
        comment: string;
        fragmentUrl: string;
      }) => {
        const wrapper = document.createElement('mark');
        wrapper.dataset.readerHighlightId = options.id;
        wrapper.textContent = options.range.toString();
        return createHighlightRecord({
          id: options.id,
          selectedHtml: options.selectedHtml,
          selectedText: options.selectedText,
          comment: options.comment,
          fragmentUrl: options.fragmentUrl,
          wrapper,
          wrapperSegments: [wrapper],
          createdAt: 40
        });
      }
    );

    const highlightManager = new ReaderHighlightManager(document);
    vi.spyOn(highlightManager, 'createHighlight').mockImplementation(createHighlight);
    const restored = restoreReaderSessionDraftHighlights({
      doc: document,
      highlightManager,
      highlights: [
        {
          id: 'saved-1',
          selectedHtml: '<mark>Beta</mark>',
          selectedText: 'Beta',
          comment: 'saved comment',
          fragmentUrl: '#saved-1',
          createdAt: 44
        }
      ]
    });

    expect(createHighlight).toHaveBeenCalledTimes(1);
    expect(createHighlight.mock.calls[0]?.[0].range.toString()).toBe('Beta');
    expect(restored.detachedHighlightIds).toEqual([]);
    expect(restored.highlights).toEqual([
      expect.objectContaining({
        id: 'saved-1',
        selectedText: 'Beta',
        comment: 'saved comment',
        createdAt: 44
      })
    ]);
  });

  it('restores duplicate reader draft text to separate document occurrences', () => {
    document.body.innerHTML = '<article><p>Echo middle Echo</p></article>';
    const createHighlight = vi.fn(
      (options: {
        id: string;
        range: Range;
        selectedHtml: string;
        selectedText: string;
        comment: string;
        fragmentUrl: string;
      }) => {
        const wrapper = document.createElement('mark');
        wrapper.dataset.readerHighlightId = options.id;
        wrapper.textContent = options.range.toString();
        return createHighlightRecord({
          id: options.id,
          selectedHtml: options.selectedHtml,
          selectedText: options.selectedText,
          comment: options.comment,
          fragmentUrl: options.fragmentUrl,
          wrapper,
          wrapperSegments: [wrapper],
          createdAt: 40
        });
      }
    );

    const highlightManager = new ReaderHighlightManager(document);
    vi.spyOn(highlightManager, 'createHighlight').mockImplementation(createHighlight);
    const restored = restoreReaderSessionDraftHighlights({
      doc: document,
      highlightManager,
      highlights: [
        {
          id: 'saved-1',
          selectedHtml: '<mark>Echo</mark>',
          selectedText: 'Echo',
          comment: 'first duplicate',
          fragmentUrl: '#saved-1',
          createdAt: 44
        },
        {
          id: 'saved-2',
          selectedHtml: '<mark>Echo</mark>',
          selectedText: 'Echo',
          comment: 'second duplicate',
          fragmentUrl: '#saved-2',
          createdAt: 45
        }
      ]
    });

    expect(createHighlight).toHaveBeenCalledTimes(2);
    expect(createHighlight.mock.calls.map(([options]) => options.range.startOffset)).toEqual([
      0, 12
    ]);
    expect(restored.detachedHighlightIds).toEqual([]);
    expect(restored.highlights).toEqual([
      expect.objectContaining({
        id: 'saved-1',
        selectedText: 'Echo',
        comment: 'first duplicate',
        createdAt: 44
      }),
      expect.objectContaining({
        id: 'saved-2',
        selectedText: 'Echo',
        comment: 'second duplicate',
        createdAt: 45
      })
    ]);
  });

  it('falls back to detached highlight rows when the saved text no longer exists', () => {
    document.body.innerHTML = '<article><p>Alpha Beta Gamma</p></article>';
    const createHighlight = vi.fn();

    const highlightManager = new ReaderHighlightManager(document);
    vi.spyOn(highlightManager, 'createHighlight').mockImplementation(createHighlight);
    const restored = restoreReaderSessionDraftHighlights({
      doc: document,
      highlightManager,
      highlights: [
        {
          id: 'detached-1',
          selectedHtml: '<mark>Missing text</mark>',
          selectedText: 'Missing text',
          comment: 'saved comment',
          fragmentUrl: '#detached-1',
          createdAt: 55
        }
      ]
    });

    expect(createHighlight).not.toHaveBeenCalled();
    expect(restored.detachedHighlightIds).toEqual(['detached-1']);
    expect(restored.highlights).toEqual([
      expect.objectContaining({
        id: 'detached-1',
        selectedText: 'Missing text',
        comment: 'saved comment',
        createdAt: 55
      })
    ]);
    expect(restored.highlights[0]?.wrapper.isConnected).toBe(false);
  });
});

it.each([
  { notebookBase: null },
  { notebookFootnotes: [null], notebookMeta: { limited: 5 } },
  { notebookBase: null, notebookMeta: { pasteFailed: true } }
])('retains readable notebook text on malformed optional metadata %j', async (fields) => {
  const storage = createDraftFixture();
  try {
    const repo = createSessionDraftRepository(storage);
    const pageUrl = 'https://example.org/metadata';
    const env = buildReaderSessionDraftEnvelope({
      draftId: 'draft',
      createdAt: Date.now(),
      pageUrl,
      pageTitle: 'Article',
      status: 'restorable',
      highlights: [],
      commentDrafts: {},
      notebook: 'irreplaceable text',
      notebookBase: 'original'
    });
    if (!env) throw new Error('Missing envelope');
    const saved = await repo.save(env);
    const key = createSessionDraftStorageKey(saved);
    await storage.set(key, {
      ...saved,
      payload: { ...saved.payload, ...fields }
    });
    const restored = await loadLatestReaderSessionDraft(repo, pageUrl);
    expect(restored?.payload.notebook).toBe('irreplaceable text');
    expect(restored?.payload.notebookMeta?.detached).toBe(true);
    if (fields.notebookMeta && 'pasteFailed' in fields.notebookMeta)
      expect(restored?.payload.notebookMeta?.pasteFailed).toBe(true);
    expect(await storage.get(key)).toBeDefined();
  } finally {
    configureSessionDraftRuntimeMessenger(null);
  }
});

it('restores every adjacent paragraph and preserves the selected occurrence of a quote', async () => {
  const { selectionAnchor } = await import('@content/reader/sessionDraftTextResolver');
  const html = '<p>Alpha</p><p>Beta</p><h2>2024</h2><p>Repeat</p><h2>2025</h2><p>Repeat</p>';
  document.body.innerHTML = html;
  const paragraphs = document.querySelectorAll('p');
  const records = [0, 1, 3].map((i) => {
    const p = paragraphs.item(i);
    const text = p.textContent ?? '';
    return {
      id: 'k' + i,
      selectedText: text,
      selectedHtml: text,
      comment: 'note-' + i,
      createdAt: i,
      fragmentUrl: '#' + i,
      anchor: selectionAnchor(p, text)
    };
  });
  document.body.innerHTML = html;
  const result = restoreReaderSessionDraftHighlights({
    doc: document,
    highlightManager: new ReaderHighlightManager(document),
    highlights: records
  });
  expect(result.detachedHighlightIds).toEqual([]);
  expect(
    [...document.querySelectorAll('p')].map((p) => p.querySelector('mark')?.textContent)
  ).toEqual(['Alpha', 'Beta', undefined, 'Repeat']);
});

it('never reattaches an anchored draft to a surviving quote from a different year', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const page = (a: string, b: string) =>
    '<h2>2024</h2><p>' + a + '</p><h2>2025</h2><p>' + b + '</p>';
  document.body.innerHTML = page('Repeat', 'Repeat');
  const anchor = selectionAnchor(document.querySelectorAll('p').item(1), 'Repeat');
  expect(anchor).toBeDefined();
  document.body.innerHTML = page('Repeat', 'Revised');
  expect(createExactTextRangeResolver(document)('Repeat', anchor)).toBeNull();
  document.body.innerHTML = page('Revised', 'Repeat');
  expect(
    createExactTextRangeResolver(document)('Repeat', anchor)?.startContainer.parentElement
  ).toBe(document.querySelectorAll('p').item(1));
});

it('rejects a remaining duplicate within the same section and checks context for legacy anchors', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  document.body.innerHTML = '<h2>Overview</h2><p>Repeat</p><p>Repeat</p>';
  const anchor = selectionAnchor(document.querySelectorAll('p').item(1), 'Repeat');
  expect(anchor).toBeDefined();
  document.body.innerHTML = '<h2>Overview</h2><p>Repeat</p><p>Revised</p>';
  expect(createExactTextRangeResolver(document)('Repeat', anchor)).toBeNull();
});

it('checks the local station even when the quote is unique inside its heading', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const page = (a: string, b: string) =>
    '<h1>Report</h1><p><strong>North</strong></p><p>' +
    a +
    '</p><p><strong>South</strong></p><p>' +
    b +
    '</p>';
  document.body.innerHTML = page('Rise', 'None');
  const anchor = selectionAnchor(document.querySelectorAll('p').item(1), 'Rise');
  expect(anchor?.section).toBeDefined();
  document.body.innerHTML = page('None', 'Rise');
  expect(createExactTextRangeResolver(document)('Rise', anchor)).toBeNull();
  document.body.innerHTML = page('Update: Rise', 'None');
  expect(createExactTextRangeResolver(document)('Rise', anchor)?.toString()).toBe('Rise');
});

it.each([10, 79, 240])(
  'keeps the record label across a new introduction and %i shared characters',
  async (length) => {
    const { selectionAnchor, createExactTextRangeResolver } =
      await import('@content/reader/sessionDraftTextResolver');
    const record = (name: string, value: string) =>
      '<section><p><strong>' +
      name +
      '站</strong></p><p>' +
      'x'.repeat(length) +
      '</p><p>' +
      value +
      '</p></section>';
    const page = (a: string, b: string, prefix = '') =>
      '<h1>Report</h1>' + prefix + record('甲', a) + record('乙', b);
    document.body.innerHTML = page('Rise', 'None');
    const anchor = selectionAnchor(document.querySelectorAll('p').item(2), 'Rise');
    expect(anchor?.block).toBeDefined();
    document.body.innerHTML = page('None', 'Rise');
    expect(createExactTextRangeResolver(document)('Rise', anchor)).toBeNull();
    document.body.innerHTML = page('Rise', 'None', '<p>New introduction</p>');
    expect(
      createExactTextRangeResolver(document)('Rise', anchor)?.startContainer.parentElement
    ).toBe(document.querySelectorAll('p').item(3));
  }
);

it('accepts legacy block hashes only when the record label was covered', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const { sha256Hex } = await import('@shared/sessionDrafts/pageIdentity');
  for (const n of [12, 90]) {
    const prefix = 'ReportNorth' + 'x'.repeat(n);
    document.body.innerHTML =
      '<h1>Report</h1><p><b>North</b></p><p>' + 'x'.repeat(n) + '</p><p>Rise</p>';
    const anchor = selectionAnchor(document.querySelectorAll('p').item(2), 'Rise');
    if (!anchor) throw new Error('Missing anchor');
    const block = sha256Hex(JSON.stringify([prefix.slice(-80), '']));
    const resolved = createExactTextRangeResolver(document)('Rise', { ...anchor, block });
    expect(resolved?.toString()).toBe(n === 12 ? 'Rise' : undefined);
  }
});

describe.each(['strong', 'plain', 'span', 'generic'])(
  'record ownership with %s labels',
  (style) => {
    it.each(['unchanged', 'swap', 'preface', 'reordered', 'editedContext', 'identical'])(
      'resolves only inside the original record after %s',
      async (mode) => {
        const { selectionAnchor, createExactTextRangeResolver } =
          await import('@content/reader/sessionDraftTextResolver');
        const q = '本期观测增加十二毫米。';
        for (const n of [0, 12, 77, 78, 79, 80, 81, 120, 512]) {
          const draw = (changed: boolean) => {
            const row = (id: string, label: string) => {
              const key = mode === 'identical' ? '某站' : label;
              const head =
                style === 'generic'
                  ? key + '</p><p><strong>通用指标</strong>'
                  : style === 'plain'
                    ? key
                    : '<' + style + '>' + key + '</' + style + '>';
              const swapped = changed && (mode === 'swap' || mode === 'identical');
              return (
                '<section><p>' +
                head +
                '</p><p>' +
                '雨'.repeat(n) +
                (changed && mode === 'editedContext' ? '修' : '') +
                '</p><p data-truth="' +
                id +
                '">' +
                ((id === 'a') !== swapped ? q : '暂无') +
                '</p></section>'
              );
            };
            const a = row('a', '甲站'),
              b = row('b', '乙站');
            document.body.innerHTML =
              '<article><h1>月报</h1>' +
              (changed && mode === 'preface' ? '<p>前言</p>' : '') +
              (changed && mode === 'reordered' ? b + a : a + b) +
              '</article>';
          };

          draw(false);
          const anchor = selectionAnchor(
            document.querySelectorAll<HTMLParagraphElement>('p[data-truth]').item(0),
            q
          );
          expect(anchor).toBeDefined();
          draw(true);
          const result = createExactTextRangeResolver(document)(q, anchor);
          const owner = result?.startContainer.parentElement?.getAttribute('data-truth') ?? null;
          expect
            .soft(owner, 'shared length ' + n)
            .toBe(['swap', 'identical'].includes(mode) ? null : 'a');
        }
      }
    );
  }
);

it('tracks the unique owner of identical quotes and rejects conflicting claims before wrapping', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const row = (owner: string) => '<section><p>' + owner + '</p><p>same</p></section>';
  document.body.innerHTML = row('A') + row('B');
  const anchor = selectionAnchor(document.querySelectorAll('p').item(1), 'same');
  document.body.innerHTML = row('B') + row('A');
  expect(createExactTextRangeResolver(document)('same', anchor)?.startContainer.parentElement).toBe(
    document.querySelectorAll('p').item(3)
  );
  const result = restoreReaderSessionDraftHighlights({
    doc: document,
    highlightManager: new ReaderHighlightManager(document),
    highlights: ['a', 'b'].map((id) => ({
      id,
      anchor,
      selectedText: 'same',
      selectedHtml: 'same',
      comment: id,
      createdAt: 1,
      fragmentUrl: '#' + id
    }))
  });
  expect(result.detachedHighlightIds).toEqual(['a', 'b']);
  expect(document.querySelector('mark')).toBeNull();
});

it('does not treat an old common tail as proof of a unique record', async () => {
  const { createExactTextRangeResolver } = await import('@content/reader/sessionDraftTextResolver');
  const { sha256Hex } = await import('@shared/sessionDrafts/pageIdentity');
  const row = (key: string, value: string) =>
    '<section><p>' + key + '</p><p>' + 'x'.repeat(90) + '</p><p>' + value + '</p></section>';
  document.body.innerHTML = '<h1>Report</h1>' + row('A', 'None') + row('B', 'Rise');
  const anchor = {
    section: sha256Hex('Report'),
    offset: 97,
    digest: '0'.repeat(64),
    block: sha256Hex(JSON.stringify(['x'.repeat(80), '']))
  };
  expect(createExactTextRangeResolver(document)('Rise', anchor)).toBeNull();
});

it.each([
  ['tr', 'th', 'td'],
  ['li', 'p', 'p']
])('follows a leading label after reordering %s records', async (tag, label, value) => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const row = (name: string, text: string) =>
    '<' +
    tag +
    '><' +
    label +
    '>' +
    name +
    '</' +
    label +
    '><' +
    value +
    '>' +
    text +
    '</' +
    value +
    '></' +
    tag +
    '>';
  const draw = (rows: string) => {
    document.body.innerHTML =
      tag === 'tr' ? '<table>' + rows + '</table>' : '<ul>' + rows + '</ul>';
  };
  draw(row('North', 'yes') + row('South', 'no'));
  const anchor = selectionAnchor(
    document.querySelectorAll<HTMLElement>(value).item(tag === 'tr' ? 0 : 1),
    'yes'
  );
  draw(row('South', 'no') + row('North', 'yes'));
  expect(createExactTextRangeResolver(document)('yes', anchor)?.toString()).toBe('yes');
  draw(row('South', 'yes') + row('North', 'no'));
  expect(createExactTextRangeResolver(document)('yes', anchor)).toBeNull();
});

it.each(['1', '前排', '2026-12-16'])(
  'requires the same subject even at a unique position %s',
  async (slot) => {
    const { selectionAnchor, createExactTextRangeResolver } =
      await import('@content/reader/sessionDraftTextResolver');
    const row = (rank: string, who: string) =>
      '<section><p>' + rank + '</p><p><strong>' + who + '</strong></p><p>Report</p></section>';
    document.body.innerHTML = '<h1>Forecast</h1>' + row(slot, 'East');
    const anchor = selectionAnchor(document.querySelectorAll('p').item(2), 'Report');
    expect(anchor).toBeDefined();
    document.body.innerHTML = '<h1>Forecast</h1>' + row(slot, 'West');
    expect.soft(createExactTextRangeResolver(document)('Report', anchor)).toBeNull();
    document.body.innerHTML += row('different', 'East');
    expect(
      createExactTextRangeResolver(document)('Report', anchor)?.startContainer.parentElement
    ).toBe(document.querySelectorAll('p').item(5));
  }
);

it('recovers a direct span label after unrelated sidebar edits, but not a replacement subject', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const draw = (label: string, ad: string) => {
    document.body.innerHTML =
      '<h1>Forecast</h1><section><span>' +
      label +
      '</span><p>Report</p></section><aside>' +
      ad +
      '</aside>';
  };
  draw('East', 'old');
  const anchor = selectionAnchor(document.querySelectorAll('p').item(0), 'Report');
  draw('East', 'new');
  expect(createExactTextRangeResolver(document)('Report', anchor)?.toString()).toBe('Report');
  draw('West', 'new');
  expect(createExactTextRangeResolver(document)('Report', anchor)).toBeNull();
});

it('does not promote a shared bold caption or an old positional digest after an owner change', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const { sha256Hex } = await import('@shared/sessionDrafts/pageIdentity');
  const row = (slot: string, name: string, value: string) =>
    '<section><p>' +
    slot +
    '</p><p>' +
    name +
    '</p><p><b>Reading</b></p><p>' +
    'x'.repeat(120) +
    '</p><p>' +
    value +
    '</p></section>';
  document.body.innerHTML = '<h1>Today</h1>' + row('A', 'East', 'Rise') + row('B', 'West', 'Fall');
  const anchor = selectionAnchor(document.querySelectorAll('p').item(4), 'Rise');
  if (!anchor) throw Error('Missing anchor');
  expect(anchor.block).toHaveLength(64);
  expect(createExactTextRangeResolver(document)('Rise', anchor)?.toString()).toBe('Rise');
  const legacy = { ...anchor, block: 'r1:' + sha256Hex(JSON.stringify(['SECTION', 'A'])).slice(3) };
  document.body.innerHTML = '<h1>Today</h1>' + row('A', 'West', 'Rise') + row('B', 'East', 'Fall');
  for (const saved of [anchor, legacy])
    expect(createExactTextRangeResolver(document)('Rise', saved)).toBeNull();
});

describe('record identity across changes of presentation and ownership', () => {
  it.each(['link-first', 'plain-first', 'link-second', 'table'])(
    'follows the same local subject twice for %s',
    async (style) => {
      const { selectionAnchor, createExactTextRangeResolver } =
        await import('@content/reader/sessionDraftTextResolver');
      const row = (name: string, n: number) => {
        const label = style.startsWith('link') ? '<a href="/' + name + '">' + name + '</a>' : name;
        const rank = '<strong>№ ' + n + '</strong>';
        const quote = '<p data-owner="' + name + '">Q</p>';
        return style === 'table'
          ? '<tr><td>' + label + '</td><th>' + n + '</th><td data-owner="' + name + '">Q</td></tr>'
          : '<section><p>' +
              (style === 'link-second' ? rank : label) +
              '</p><p>' +
              (style === 'link-second' ? label : rank) +
              '</p>' +
              quote +
              '</section>';
      };
      const draw = (reverse: boolean) => {
        const body = row(reverse ? 'West' : 'East', 1) + row(reverse ? 'East' : 'West', 2);
        document.body.innerHTML =
          '<h1>Report</h1>' + (style === 'table' ? '<table>' + body + '</table>' : body);
      };
      draw(false);
      const anchor = selectionAnchor(
        document.querySelectorAll<HTMLElement>('[data-owner]').item(0),
        'Q'
      );
      expect(anchor).toBeDefined();
      for (const step of [true, false]) {
        draw(step);
        expect
          .soft(
            createExactTextRangeResolver(document)('Q', anchor)?.startContainer.parentElement
              ?.dataset.owner
          )
          .toBe('East');
      }
    }
  );

  it.each(['outer', 'repeated', 'changed-link'])(
    'does not let a surviving slot claim a different subject (%s)',
    async (mode) => {
      const { selectionAnchor, createExactTextRangeResolver } =
        await import('@content/reader/sessionDraftTextResolver');
      const draw = (change: boolean) => {
        const row = (who: string, n: number) =>
          '<section><p>' + n + '</p><p>' + who + '</p><p class="q">Q</p></section>';
        const east = change ? 'West' : 'East';
        document.body.innerHTML =
          '<h1>Report</h1>' +
          (mode === 'outer'
            ? '<section><p>' +
              east +
              '</p><ul><li><p>Rain</p><p class="q">Q</p></li></ul></section>'
            : mode === 'changed-link'
              ? '<section><p><a href="/' + east + '">Station</a></p><p class="q">Q</p></section>'
              : row(east, 1) + row(change ? 'East' : 'West', 2) + row('East', 3) + row('West', 4));
      };
      draw(false);
      const anchor = selectionAnchor(document.querySelectorAll<HTMLElement>('.q').item(0), 'Q');
      expect(anchor).toBeDefined();
      expect(createExactTextRangeResolver(document)('Q', anchor)?.toString()).toBe('Q');
      draw(true);
      expect(createExactTextRangeResolver(document)('Q', anchor)).toBeNull();
    }
  );

  it('requires actual subject evidence for a short legacy bold caption', async () => {
    const { createExactTextRangeResolver } =
      await import('@content/reader/sessionDraftTextResolver');
    const { sha256Hex } = await import('@shared/sessionDrafts/pageIdentity');
    const row = (label: string, quote: string) =>
      '<section><p>' + label + '</p><p><b>Units</b></p><p>short</p><p>' + quote + '</p></section>';
    const anchor = {
      section: sha256Hex('Report'),
      offset: 20,
      digest: sha256Hex(JSON.stringify(['ReportEastUnitsshort', 'WestUnitsshortN'])),
      block: sha256Hex(JSON.stringify(['record', 'Units', 'short']))
    };
    document.body.innerHTML = '<h1>Report</h1>' + row('East', 'N') + row('West', 'Q');
    expect(createExactTextRangeResolver(document)('Q', anchor)).toBeNull();
  });
});

// Serialized by the original selectionAnchor on the two-record fixture.
// A generic caption may consume the entire digest without identifying its owner.
it.each([
  {
    style: 'plain',
    n: 47,
    anchor: {
      section: '532eaabd9574880dbf76b9b8cc00832c20a6ec113d682299550d7a6e0f345e25',
      block: 'b2bfcdc8c66e82a2c9cb4ff3b7113aef64c6ae76b73d94d9c590078bad7c1840',
      offset: 55,
      digest: '33e3f299c1a5af01a523b7185eb4633ce052846152ea70b11ef12940478ceb01'
    }
  },
  {
    style: 'plain',
    n: 48,
    anchor: {
      section: '532eaabd9574880dbf76b9b8cc00832c20a6ec113d682299550d7a6e0f345e25',
      block: '197373f99201e5d762c740bacecb8267d37fc1faeea7168645e89f69f50a5592',
      offset: 56,
      digest: '40aa7568fa24e9b3d9720c986f94c892b1d3e081d273c0de8cfc6e808ff830b5'
    }
  },
  {
    style: 'plain',
    n: 49,
    anchor: {
      section: '532eaabd9574880dbf76b9b8cc00832c20a6ec113d682299550d7a6e0f345e25',
      block: 'd0d9a77be83e6c0af56046e6093dccc31e45a13797f7122324444aef74fcc9af',
      offset: 57,
      digest: '40aa7568fa24e9b3d9720c986f94c892b1d3e081d273c0de8cfc6e808ff830b5'
    }
  },
  {
    style: 'generic',
    n: 47,
    anchor: {
      section: '532eaabd9574880dbf76b9b8cc00832c20a6ec113d682299550d7a6e0f345e25',
      block: '5eea0c527e9264a3174710a5049abbae9e4e4625473a4059794a8b2d18ac017d',
      offset: 57,
      digest: '8e9336b5e4fbe459377b8983ca1de873da670757de975fc7822cefa82d83d5ee'
    }
  },
  {
    style: 'generic',
    n: 48,
    anchor: {
      section: '532eaabd9574880dbf76b9b8cc00832c20a6ec113d682299550d7a6e0f345e25',
      block: 'b3718faf03c6422c366e6125dd4c95c71bf4a0a50f705ac8fe050dc0c3a321da',
      offset: 58,
      digest: '1bfc216b25dd866430671593b104b18ab6c4b4e8d103d1f5f38fb7479c38d9ee'
    }
  },
  {
    style: 'generic',
    n: 49,
    anchor: {
      section: '532eaabd9574880dbf76b9b8cc00832c20a6ec113d682299550d7a6e0f345e25',
      block: '6dbb3258bf83e334a8aacb30e2637e2762330c32b6a82913306989fbe7763971',
      offset: 59,
      digest: '1bfc216b25dd866430671593b104b18ab6c4b4e8d103d1f5f38fb7479c38d9ee'
    }
  }
])(
  'requires complete legacy subject evidence for $style at $n characters',
  async ({ style, n, anchor }) => {
    const { createExactTextRangeResolver } =
      await import('@content/reader/sessionDraftTextResolver');
    const row = (label: string, quote: string) =>
      '<section><p>' +
      label +
      '</p>' +
      (style === 'generic' ? '<p><b>读数</b></p>' : '') +
      '<p>' +
      'x'.repeat(n) +
      '</p><p>' +
      quote +
      '</p></section>';
    function resolve(a: string, b: string) {
      document.body.innerHTML = '<h1>Test</h1>' + a + b;
      return (
        createExactTextRangeResolver(document)('Q', anchor)?.startContainer.parentElement ?? null
      );
    }
    const original = resolve(row('East', 'Q'), row('West', 'N'));
    expect
      .soft(original)
      .toBe(style === 'plain' ? document.querySelector('section p:last-child') : null);
    expect(resolve(row('Lake', 'Q'), row('West', 'N'))).toBeNull();
    expect(resolve(row('East', 'N'), row('West', 'Q'))).toBeNull();
    expect(resolve(row('East', 'Q'), row('East', 'N'))).toBeNull();
    expect(resolve(row('East', 'Q'), row('West', 'Q'))).toBeNull();
    // Only the first 48 characters after Q were retained. A change beyond
    // that window leaves all available evidence intact.
    expect(resolve(row('East', 'Q'), row('West', 'Y'))).toBe(
      style === 'plain' ? document.querySelector('section p:last-child') : null
    );
    expect(resolve(row('East', 'Q'), row('Rest', 'N'))).toBeNull();
  }
);

// Frozen from c3ddd773, including the r1/r2 keys used by its legacy index.
it('preserves serialized anchors inside and outside a table and reads all record versions', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const row = (name: string) => '<tr><th>' + name + '</th><td>Q</td></tr>';
  const draw = (first: string, second: string) => {
    document.body.innerHTML =
      '<h2>Report</h2><p>Outside</p><table>' + row(first) + row(second) + '</table>';
  };
  draw('East', 'West');
  const section = 'b6ce788d9786917c9d19adaa0d904213365607c7f683d7277f508dcf142b4cc2';
  const snapshot = {
    section,
    offset: 13,
    digest: '2b44e4a102ddbb66ded33827e3fc45bde4c0b5703290f599b7ff5b207d7d653b',
    block: 's1:2fcdb5de5464d0d0cfdef6173006e032dde0cc1f900fe42c60c03ca728d83'
  };
  const quote = {
    section,
    offset: 17,
    digest: 'e4ad3004f91b9cc39d5bf1bcc59bde11d99254bcaa4481deafb48543f12bb6c2',
    block: 'r3:e1208c231807fc0af1d4b3bb782b19-000000000000000000000000000000'
  };
  expect(selectionAnchor(document.querySelectorAll('p').item(0), 'Outside')).toEqual({
    section,
    offset: 6,
    digest: '7d96e6fe4dfe538e8919b20c8dde528d0956fb9db43e857dee49fd2f76c7f021',
    block: '706ed04b0de33dc5db6f207456ccb4ff64cac99129734d6e1e12f84c171e1cd1'
  });
  expect(selectionAnchor(document.querySelectorAll('th').item(0), 'East')).toEqual(snapshot);
  expect(selectionAnchor(document.querySelectorAll('td').item(0), 'Q')).toEqual(quote);
  expect(createExactTextRangeResolver(document)('East', snapshot)?.toString()).toBe('East');
  draw('West', 'East');
  const moved = createExactTextRangeResolver(document);
  expect(moved('East', snapshot)).toBeNull();
  const blocks = [
    'r1:8bf93055737673b90340345c47ee3d9ad605291394ea77cdb507d253dd8d2',
    'r2:c498bf93055737673b90340345c47e-000000000000000000000000000000',
    quote.block
  ];
  for (const block of blocks) {
    expect(moved('Q', { ...quote, block })?.startContainer.parentElement).toBe(
      document.querySelectorAll('td').item(1)
    );
  }
  draw('West', 'North');
  const removed = createExactTextRangeResolver(document);
  for (const block of blocks) expect(removed('Q', { ...quote, block })).toBeNull();
});

it('rejects a surviving quote after its twin under the same heading text is deleted', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const entry = '<h2>Report</h2><p>Q</p>';
  document.body.innerHTML = entry + entry;
  const anchor = selectionAnchor(document.querySelectorAll('p').item(1), 'Q');
  expect(anchor).toBeDefined();
  expect(anchor?.section).toBeUndefined();
  document.body.innerHTML = entry;
  expect(createExactTextRangeResolver(document)('Q', anchor)).toBeNull();
});

it('rejects a nested table quote when its outer record changes', async () => {
  const { selectionAnchor, createExactTextRangeResolver } =
    await import('@content/reader/sessionDraftTextResolver');
  const draw = (owner: string) => {
    document.body.innerHTML =
      '<section><p>' + owner + '</p><table><tr><th>Inner</th><td>Q</td></tr></table></section>';
  };
  draw('East');
  const anchor = selectionAnchor(document.querySelectorAll('td').item(0), 'Q');
  expect(anchor).toEqual({
    offset: 9,
    digest: '841bfbfa17d7fb30b87841ac5bfbfc4a420575aa1763f2ec29f48c65876d9c65',
    block: 'r3:93d3be6229b8bd580d31b4d6a7ec49-000000000000000000000000000000'
  });
  draw('West');
  expect(createExactTextRangeResolver(document)('Q', anchor)).toBeNull();
});
