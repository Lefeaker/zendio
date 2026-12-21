/* @vitest-environment jsdom */
import { observePageTransitions } from '../../../utils/pageTransition';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../setup/globalSetup';
import { buildReaderSessionDraftEnvelope } from '@content/reader/sessionDrafts';
import { ReaderHighlightManager } from '@content/reader/services/highlightManager';
import { __resetContentSessionRegistryForTests } from '@content/runtime/contentSessionRegistry';
import {
  createSessionDraftStorageKey,
  type ReaderSessionDraftEnvelope,
  type SessionDraftEnvelope
} from '@shared/sessionDrafts';
import type { SessionCommentDraftSnapshot } from '@content/shared/panels/sessionCommentDrafts';
import {
  createDeferred,
  createPersistedHighlightRecord,
  createSelectionPayload,
  createSessionContext,
  flushDraftPersistence,
  getSessionHarness,
  getTelemetryMessages,
  settleReaderMutation
} from './readerSessionTestHarness';

describe('ReaderSession drafts', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = '';
    document.documentElement.removeAttribute('data-aiob-reader-active');
    document.body.removeAttribute('data-aiobReaderHighlight');
    document.body.removeAttribute('data-aiobReaderHighlightTheme');
    __resetContentSessionRegistryForTests(document);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('restores stored highlights, comment drafts, and destination from the latest reader draft', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-05T00:00:00.000Z'));
    const context = createSessionContext();
    const now = Date.now();
    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-1',
      createdAt: now - 10,
      now,
      pageUrl: 'https://example.com/article',
      pageTitle: 'Restored article',
      destination: { kind: 'vault', vaultId: 'research' },
      highlights: [
        createPersistedHighlightRecord({
          id: 'saved-1',
          selectedText: 'Hello reader session world.',
          selectedHtml: '<mark>Hello reader session world.</mark>',
          comment: 'remember this',
          fragmentUrl: '#saved-1',
          createdAt: 15
        })
      ],
      commentDrafts: {
        'saved-1': 'unsaved note'
      },
      status: 'restorable'
    });
    if (!envelope) {
      throw new Error('expected restorable reader envelope');
    }
    await context.draftRepository.save(envelope);

    await context.session.initialize();

    expect(getSessionHarness(context.session).__testHighlights).toEqual([
      expect.objectContaining({
        id: 'saved-1',
        selectedText: 'Hello reader session world.',
        comment: 'remember this',
        createdAt: 15
      })
    ]);
    expect(context.view.currentDrafts).toEqual({
      'saved-1': 'unsaved note'
    });
    expect(context.view.setHighlights).toHaveBeenLastCalledWith(expect.any(Array), {});
    expect(context.view.updateDestination).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'vault:research',
        kind: 'vault',
        label: 'Research Vault'
      })
    );
    expect(
      getTelemetryMessages(context).find((message) => message.event === 'reader_draft_restored')
    ).toEqual({
      type: 'ANALYTICS_EVENT',
      event: 'reader_draft_restored',
      params: {
        highlight_count_bucket: 'one',
        outcome: 'completed',
        detached_highlight_count_bucket: 'zero',
        duration_bucket: 'under_100ms'
      }
    });

    await flushDraftPersistence();

    await expect(
      context.draftRepository.loadLatest('reader', 'https://example.com/article')
    ).resolves.toMatchObject({
      draftId: 'reader-draft-1',
      status: 'active'
    });
  });

  it('releases an adopted draft if navigation occurs while Reader is starting', async () => {
    const previousUrl = window.location.href;
    const pageUrl = new URL('/reader-draft-a', previousUrl).href;
    window.history.replaceState(null, '', pageUrl);
    try {
      const context = createSessionContext();
      const now = Date.now();
      const draft = buildReaderSessionDraftEnvelope({
        draftId: 'reader-spa-before-start',
        createdAt: now,
        now,
        pageUrl,
        pageTitle: 'Reader draft',
        highlights: [createPersistedHighlightRecord()],
        commentDrafts: {},
        status: 'restorable'
      });
      if (!draft) throw new Error('expected reader draft');
      await context.draftRepository.save(draft);
      const claim = await context.draftRepository.selectAndClaim({
        operation: 'selectAndClaim',
        mode: 'reader',
        requestId: 'reader-spa-claim',
        pageUrl
      });
      if (claim.outcome !== 'claimed' || claim.envelope?.mode !== 'reader') {
        throw new Error('expected claimed reader draft');
      }

      const expectedEnvironment = await context.environment.start();
      context.environment.start.mockClear();
      const environment = createDeferred<typeof expectedEnvironment>();
      context.environment.start.mockReturnValueOnce(environment.promise);
      const session = context.createSession(pageUrl, claim.envelope as ReaderSessionDraftEnvelope);
      const started = session.start();
      await vi.waitFor(() => expect(context.environment.start).toHaveBeenCalledOnce());
      window.history.replaceState(null, '', '/reader-draft-b');
      environment.resolve(expectedEnvironment);
      await expect(started).rejects.toThrow('SESSION_DRAFT_RESTORE_PAGE_CHANGED');

      expect(context.getCallbacks()).toBeUndefined();
      const list = await context.draftRepository.list({
        operation: 'list',
        mode: 'reader',
        pageUrl
      });
      expect(list).toMatchObject({ outcome: 'listed', envelopes: [{ status: 'restorable' }] });
      if (list.outcome === 'listed') expect(list.envelopes[0]).not.toHaveProperty('lease');
    } finally {
      window.history.replaceState(null, '', previousUrl);
    }
  });

  it('merges the latest reader draft with the already visible initial highlight', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-05T00:00:00.000Z'));
    const context = createSessionContext();
    const manager = new ReaderHighlightManager(document);
    context.highlightManager.createHighlight.mockImplementation(
      manager.createHighlight.bind(manager)
    );
    context.highlightManager.unwrapHighlight.mockImplementation(
      manager.unwrapHighlight.bind(manager)
    );

    const content = document.getElementById('content')?.firstChild;
    if (!content) {
      throw new Error('content missing');
    }
    const now = Date.now();
    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-1',
      createdAt: now - 10,
      now,
      pageUrl: 'https://example.com/article',
      pageTitle: 'Restored article',
      destination: { kind: 'vault', vaultId: 'research' },
      highlights: [
        createPersistedHighlightRecord({
          id: 'saved-1',
          selectedText: 'Hello reader session world.',
          selectedHtml: '<mark>Hello reader session world.</mark>',
          comment: 'remember this',
          fragmentUrl: '#saved-1',
          createdAt: 15
        })
      ],
      commentDrafts: {
        'saved-1': 'unsaved note'
      },
      status: 'restorable'
    });
    if (!envelope) {
      throw new Error('expected restorable reader envelope');
    }
    await context.draftRepository.save(envelope);

    const range = document.createRange();
    range.setStart(content, 6);
    range.setEnd(content, 20);

    await context.session.initialize({
      range,
      selectedHtml: '<mark>reader session</mark>',
      selectedText: 'reader session',
      comment: 'fresh note',
      destination: { kind: 'downloads' }
    });

    expect(getSessionHarness(context.session).__testHighlights).toEqual([
      expect.objectContaining({
        id: 'saved-1',
        selectedText: 'Hello reader session world.',
        comment: 'remember this',
        createdAt: 15
      }),
      expect.objectContaining({
        selectedText: 'reader session',
        comment: 'fresh note'
      })
    ]);
    expect(context.view.currentDrafts).toEqual({
      'saved-1': 'unsaved note'
    });
    expect(context.view.updateDestination).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'vault:research',
        kind: 'vault',
        label: 'Research Vault'
      })
    );

    await flushDraftPersistence();

    const persistedDraft = await context.draftRepository.loadLatest(
      'reader',
      'https://example.com/article'
    );
    if (!persistedDraft || persistedDraft.mode !== 'reader') {
      throw new Error('reader draft missing');
    }
    expect(persistedDraft.draftId).toBe('reader-draft-1');
    expect(persistedDraft.status).toBe('active');
    expect(persistedDraft.payload.destination).toEqual({
      kind: 'vault',
      vaultId: 'research'
    });
    expect(persistedDraft.payload.commentDrafts).toEqual({
      'saved-1': 'unsaved note'
    });
    const persistedHighlights = persistedDraft.payload.highlights ?? [];
    expect(
      persistedHighlights.some(
        ({ id, selectedText, comment }) =>
          id === 'saved-1' &&
          selectedText === 'Hello reader session world.' &&
          comment === 'remember this'
      )
    ).toBe(true);
    expect(
      persistedHighlights.some(
        ({ selectedText, comment }) => selectedText === 'reader session' && comment === 'fresh note'
      )
    ).toBe(true);
    context.session.destroy();
    await vi.waitFor(() => expect(context.view.destroy).toHaveBeenCalledTimes(1));
    expect(document.querySelectorAll('mark.aiob-reader-highlight')).toHaveLength(0);
    expect(document.getElementById('content')?.textContent).toBe('Hello reader session world.');
  });

  it('tracks detached highlight counts when a restored reader draft can only hydrate detached rows', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-05T00:00:00.000Z'));
    const context = createSessionContext();
    const now = Date.now();
    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-detached',
      createdAt: now - 10,
      now,
      pageUrl: 'https://example.com/article',
      pageTitle: 'Detached article',
      destination: { kind: 'downloads' },
      highlights: [
        createPersistedHighlightRecord({
          id: 'detached-1',
          selectedText: 'Missing reader text',
          selectedHtml: '<mark>Missing reader text</mark>',
          comment: 'detached note',
          fragmentUrl: '#detached-1',
          createdAt: 15
        })
      ],
      commentDrafts: {},
      status: 'restorable'
    });
    if (!envelope) {
      throw new Error('expected detached reader envelope');
    }
    await context.draftRepository.save(envelope);

    await context.session.initialize();

    expect(getSessionHarness(context.session).__testHighlights).toEqual([
      expect.objectContaining({
        id: 'detached-1',
        selectedText: 'Missing reader text',
        comment: 'detached note',
        createdAt: 15
      })
    ]);
    expect(getSessionHarness(context.session).__testHighlights[0]?.wrapper.isConnected).toBe(false);
    expect(
      getTelemetryMessages(context).find((message) => message.event === 'reader_draft_restored')
    ).toEqual({
      type: 'ANALYTICS_EVENT',
      event: 'reader_draft_restored',
      params: {
        highlight_count_bucket: 'one',
        outcome: 'completed',
        detached_highlight_count_bucket: 'one',
        duration_bucket: 'under_100ms'
      }
    });
  });

  it('tracks failed draft restore outcomes and removes invalid candidates without hydrating reader state', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-05T00:00:00.000Z'));
    const context = createSessionContext();
    const now = Date.now();
    const envelope = buildReaderSessionDraftEnvelope({
      draftId: 'reader-draft-invalid',
      createdAt: now - 10,
      now,
      pageUrl: 'https://example.com/article',
      pageTitle: 'Broken article',
      destination: { kind: 'downloads' },
      highlights: [
        createPersistedHighlightRecord({
          id: 'saved-1',
          selectedText: 'Hello reader session world.',
          selectedHtml: '<mark>Hello reader session world.</mark>',
          comment: 'remember this',
          fragmentUrl: '#saved-1',
          createdAt: 15
        })
      ],
      commentDrafts: {
        'saved-1': 'unsaved note'
      },
      status: 'restorable'
    });
    if (!envelope) {
      throw new Error('expected invalid reader envelope');
    }
    await context.draftRepository.save(envelope);
    const invalidDraftStorageKey = createSessionDraftStorageKey({
      mode: envelope.mode,
      pageKey: envelope.pageKey,
      draftId: envelope.draftId
    });
    await context.storageLocal.set(invalidDraftStorageKey, {
      ...envelope,
      payload: {
        ...envelope.payload,
        commentDrafts: [] as unknown as SessionCommentDraftSnapshot
      }
    } as SessionDraftEnvelope);

    await context.session.initialize();

    expect(getSessionHarness(context.session).__testHighlights).toEqual([]);
    expect(context.view.currentDrafts).toEqual({});
    expect(
      getTelemetryMessages(context).find((message) => message.event === 'reader_draft_restored')
    ).toEqual({
      type: 'ANALYTICS_EVENT',
      event: 'reader_draft_restored',
      params: {
        highlight_count_bucket: 'one',
        outcome: 'failed',
        duration_bucket: 'under_100ms'
      }
    });
    await expect(
      context.draftRepository.loadLatest('reader', 'https://example.com/article')
    ).resolves.toBeNull();
  });

  it.each(['owned', 'first-save', 'uncommitted'])(
    'only transfers a Reader edit after its own committed save (%s)',
    async (state) => {
      const native = observePageTransitions();
      vi.useFakeTimers();
      const context = createSessionContext();
      await context.session.initialize();
      getSessionHarness(context.session).__setTestHighlights([
        createPersistedHighlightRecord({ id: 'note', comment: 'original' })
      ]);
      const { draftMessages, emitCommentDraftChange, draftRepository } = context;
      const read = () => draftRepository.listCandidates('reader', 'https://example.com/article');
      if (state !== 'first-save') {
        emitCommentDraftChange({ note: 'owned' });
        await settleReaderMutation(getSessionHarness(context.session).persistDraftMutation());
      }
      const held =
        state === 'uncommitted'
          ? draftMessages.deferNext('save')
          : draftMessages.deferNextResponse('save');
      try {
        emitCommentDraftChange({ note: 'first' });
        await flushDraftPersistence();
        await vi.waitFor(async () => {
          expect((await read())[0]?.payload.commentDrafts).toEqual({
            note: state === 'uncommitted' ? 'owned' : 'first'
          });
        });
        const [prior] = await read();

        emitCommentDraftChange({ note: 'latest' });
        window.dispatchEvent(new Event('beforeunload'));
        native('pagehide', false);
        await flushDraftPersistence();
        const releases = draftMessages.observed.filter((r) => r.operation === 'releaseLease');
        expect(releases).toHaveLength(1);
        // No documentId is available. Possession of the private first-save
        // token must be verified before applying a first-lease transfer.
        if (state === 'first-save') {
          expect(releases[0]?.leaseId).toBeNull();
          expect(releases[0]).toHaveProperty('creationProof', expect.any(String));
        } else {
          expect(releases[0]?.afterSave).toMatchObject({
            requestId: draftMessages.observed.filter((r) => r.operation === 'save').at(-1)
              ?.requestId,
            payload: { commentDrafts: { note: 'latest' } }
          });
        }
        await vi.waitFor(async () =>
          expect(await read()).toMatchObject([
            state !== 'uncommitted'
              ? {
                  status: 'restorable',
                  draftId: prior.draftId,
                  payload: { commentDrafts: { note: 'latest' } }
                }
              : prior
          ])
        );
        held.resolve();
        await vi.waitFor(async () =>
          expect(await read()).toMatchObject([
            { status: 'restorable', payload: { commentDrafts: { note: 'latest' } } }
          ])
        );
      } finally {
        held.resolve();
        context.session.suspendForReload();
      }
    }
  );

  it('flushes a restorable reader draft on pagehide after prior mutation-time saves', async () => {
    const native = observePageTransitions();
    vi.useFakeTimers();
    const context = createSessionContext();
    await context.session.initialize();

    const content = document.getElementById('content');
    if (!content?.firstChild) {
      throw new Error('content node missing');
    }

    await settleReaderMutation(
      getSessionHarness(context.session).handleSelection(createSelectionPayload(content.firstChild))
    );

    const read = () =>
      context.draftRepository.listCandidates('reader', 'https://example.com/article');
    const [active] = await read();
    expect(active?.status).toBe('active');
    expect(active?.lease).toBeDefined();
    native('pagehide', true);
    await flushDraftPersistence();
    expect(await read()).toMatchObject([{ status: 'active', lease: active.lease }]);
    native('pageshow', true);
    native('pagehide', false);
    await flushDraftPersistence();

    await expect(
      context.draftRepository.listCandidates('reader', 'https://example.com/article')
    ).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ status: 'restorable' })]));
  });

  it('does not create a durable reader draft when the session stays empty', async () => {
    vi.useFakeTimers();
    const context = createSessionContext();
    await context.session.initialize();

    const callbacks = context.getCallbacks();
    if (!callbacks?.onSelectDestination) {
      throw new Error('destination callback missing');
    }

    await settleReaderMutation(Promise.resolve(callbacks.onSelectDestination('downloads')));

    await expect(
      context.draftRepository.loadLatest('reader', 'https://example.com/article')
    ).resolves.toBeNull();
  });
});
