/* @vitest-environment jsdom */
import { observePageTransitions } from '../../../utils/pageTransition';

import {
  __resetContentSessionRegistryForTests,
  isVideoSessionActive
} from '@content/runtime/contentSessionRegistry';
import { createSessionDraftStorageKey } from '@shared/sessionDrafts';
import { createSessionDraftRepository } from '@content/sessionDrafts/sessionDraftRepository';
import { configureSessionDraftRuntimeMessenger } from '@content/sessionDrafts/sessionDraftTabContext';
import type { SessionDraftOwnerContext } from '@shared/sessionDrafts';
import type { VideoPanelCallbacks } from '@content/video/application/videoPanelModel';
import type { VideoSessionView } from '@content/video/application/videoSessionView';
import { createVideoPanelViewFactory } from '@content/video/presentation/videoPanelView';
import { VideoSession } from '@content/video/session';
import {
  buildVideoSessionDraftPayload,
  createVideoSessionDraftEnvelope
} from '@content/video/sessionDrafts';
import { DEFAULT_SESSION_MESSAGES } from '@content/video/sessionMessages';
import type { VideoSessionDependencies } from '@content/video/sessionTypes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  DraftMutationCase,
  SessionTestApi,
  TabContextProbeResponse
} from './videoSessionTestHarness';
import {
  createDeferred,
  createDependencies,
  createView,
  flushMutationWork,
  getSessionDraftMessageFixture,
  readVideoDraftPayload,
  isTabContextProbeMessage,
  listVideoDraftCandidates,
  loadLatestVideoDraft,
  pickUnrelatedCaptureId,
  readDraftIndex,
  readLatestVideoDraftCandidate,
  readStoredVideoDraft,
  removalCallIncludesKey,
  requireMountedPanelCallbacks,
  requirePromise,
  requireVideoElement,
  resetVideoSessionHarnessMocks,
  restoreVideoSessionHarnessGlobals,
  seedTimestampCaptures,
  toSessionTestApi,
  waitForMockCalls
} from './videoSessionTestHarness';

describe('VideoSession drafts', () => {
  beforeEach(() => {
    document.body.innerHTML = '<h1>Video Title</h1><video></video>';
    document.title = 'Video Title___哔哩哔哩_bilibili';
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: vi.fn(),
      configurable: true
    });
    __resetContentSessionRegistryForTests(document);
    resetVideoSessionHarnessMocks();
  });

  afterEach(() => {
    restoreVideoSessionHarnessGlobals();
  });

  it('updates live draft state without hydrating stale panel state back into the view', async () => {
    vi.useFakeTimers();
    const hydrateCommentDrafts = vi.fn<NonNullable<VideoSessionView['hydrateCommentDrafts']>>();
    const view = createView({ hydrateCommentDrafts });
    let mountedCallbacks: VideoPanelCallbacks | null = null;
    const deps = createDependencies();
    deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
      mountedCallbacks = callbacks;
      return view;
    });
    const session = new VideoSession(document, deps);
    const sessionApi = toSessionTestApi(session);

    await session.start();
    hydrateCommentDrafts.mockClear();

    requireMountedPanelCallbacks(mountedCallbacks).onCommentDraftChange?.({
      'timestamp-1': 'live draft from panel input'
    });
    await vi.advanceTimersByTimeAsync(200);

    expect(sessionApi.state.commentDrafts).toEqual({
      'timestamp-1': 'live draft from panel input'
    });
    expect(hydrateCommentDrafts).not.toHaveBeenCalled();

    sessionApi.cleanup();
    vi.useRealTimers();
  });

  it.each([true, false])(
    'preserves edits made during timestamp creation (beginEditing=%s)',
    async (beginEditing) => {
      vi.useFakeTimers();
      const deps = createDependencies();
      const view = createView();
      let mounted: VideoPanelCallbacks | null = null;
      deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
        mounted = callbacks;
        return view;
      });
      const session = new VideoSession(document, deps);
      const api = toSessionTestApi(session);
      const gate = createDeferred<void>();
      try {
        await session.start();
        const storage = vi.mocked(deps.storage.local.setMany);
        const original = storage.getMockImplementation();
        if (!original) throw new Error('Missing storage implementation');
        storage.mockClear();
        storage.mockImplementationOnce(async (...args) => {
          await gate.promise;
          return original(...args);
        });
        const adding = api.addCurrentTimestamp('button', { beginEditing, comment: 'original' });
        await waitForMockCalls(storage);
        const id = api.state.captures[0]?.id;
        if (!id) throw new Error('Missing optimistic capture');
        requireMountedPanelCallbacks(mounted).onCommentDraftChange?.({ [id]: 'new draft' });
        gate.resolve();
        await adding;
        expect(api.state.commentDrafts?.[id]).toBe('new draft');
        expect(view.stopEditing).not.toHaveBeenCalledWith(id);
        expect(view.beginEditingCapture).not.toHaveBeenCalledWith(id, 'original');
      } finally {
        gate.resolve();
        api.cleanup();
        vi.useRealTimers();
      }
    }
  );

  const draftMutationCases: DraftMutationCase[] = [
    {
      label: 'submit another capture',
      act: async (
        _api: SessionTestApi,
        ids: string[],
        activeId: string,
        _session: VideoSession,
        callbacks: VideoPanelCallbacks
      ) => {
        const unrelatedId = pickUnrelatedCaptureId(ids, activeId);
        await requirePromise(callbacks.onSubmitCaptureEdit(unrelatedId, 'edited comment'));
      }
    },
    {
      label: 'add timestamp',
      act: async (
        api: SessionTestApi,
        _ids: string[],
        _activeId: string,
        _session: VideoSession,
        _callbacks: VideoPanelCallbacks
      ) => {
        await api.addCurrentTimestamp('button', { beginEditing: false });
      }
    },
    {
      label: 'toggle screenshot',
      act: async (
        api: SessionTestApi,
        ids: string[],
        activeId: string,
        _session: VideoSession,
        _callbacks: VideoPanelCallbacks
      ) => {
        await api.toggleCaptureScreenshot(pickUnrelatedCaptureId(ids, activeId));
      }
    },
    {
      label: 'ingest fragment',
      act: (
        _api: SessionTestApi,
        _ids: string[],
        _activeId: string,
        session: VideoSession,
        _callbacks: VideoPanelCallbacks
      ) => {
        session.ingestTextCapture('<p>Selected text</p>', 'Selected text', 'fragment note');
      }
    },
    {
      label: 'delete another capture',
      act: (
        _api: SessionTestApi,
        ids: string[],
        activeId: string,
        _session: VideoSession,
        callbacks: VideoPanelCallbacks
      ) => {
        callbacks.onDeleteCapture(pickUnrelatedCaptureId(ids, activeId));
      }
    },
    {
      label: 'select destination',
      act: async (
        _api: SessionTestApi,
        _ids: string[],
        _activeId: string,
        _session: VideoSession,
        callbacks: VideoPanelCallbacks
      ) => {
        if (!callbacks.onSelectDestination) {
          throw new Error('destination callback was not mounted');
        }
        const selectPromise = requirePromise(callbacks.onSelectDestination('downloads'));
        await vi.advanceTimersByTimeAsync(200);
        await selectPromise;
      }
    }
  ];

  const activeDraftCases = [
    { label: 'first', activeIndex: 1 },
    { label: 'middle', activeIndex: 4 },
    { label: 'sixth', activeIndex: 6 },
    { label: 'last', activeIndex: 8 }
  ] as const;

  it.each(
    draftMutationCases.flatMap((mutationCase) =>
      activeDraftCases.map(
        (activeCase) =>
          [activeCase.label, mutationCase.label, activeCase.activeIndex, mutationCase.act] as const
      )
    )
  )(
    'syncs the %s active draft before %s',
    async (_activeLabel, _mutationLabel, activeIndex, act) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
      const activeId = `timestamp-${activeIndex}`;
      const activeDraft = `${activeId} draft that must survive runtime mutation`;
      const snapshotCommentDrafts = vi.fn(() => ({ [activeId]: activeDraft }));
      const view = createView({ snapshotCommentDrafts });
      let mountedCallbacks: VideoPanelCallbacks | null = null;
      const deps = createDependencies();
      deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
        mountedCallbacks = callbacks;
        return view;
      });
      const session = new VideoSession(document, deps);
      const sessionApi = toSessionTestApi(session);

      await session.start();
      const ids = seedTimestampCaptures(sessionApi, 8);
      sessionApi.state.commentDrafts = {
        [activeId]: 'stale draft that should be replaced'
      };
      snapshotCommentDrafts.mockClear();
      Object.defineProperty(requireVideoElement(), 'currentTime', {
        value: 99,
        configurable: true
      });

      await act(sessionApi, ids, activeId, session, requireMountedPanelCallbacks(mountedCallbacks));
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(200);

      expect(sessionApi.state.commentDrafts).toMatchObject({
        [activeId]: activeDraft
      });
      expect(snapshotCommentDrafts).toHaveBeenCalled();
      const draftCandidates = await listVideoDraftCandidates(deps);
      expect(
        draftCandidates.some(
          (candidate) => candidate.payload.commentDrafts?.[activeId] === activeDraft
        )
      ).toBe(true);

      sessionApi.cleanup();
      vi.useRealTimers();
    }
  );

  it('syncs live sixth draft before pagehide flush persists a restorable draft', async () => {
    const native = observePageTransitions();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
    const sixthDraft = 'sixth draft that must survive pagehide flush';
    const view = createView({
      snapshotCommentDrafts: vi.fn(() => ({ 'timestamp-6': sixthDraft }))
    });
    const deps = createDependencies();
    const session = new VideoSession(document, {
      ...deps,
      viewFactory: {
        createView: vi.fn(() => view)
      }
    } as VideoSessionDependencies);
    const sessionApi = toSessionTestApi(session);

    await session.start();
    seedTimestampCaptures(sessionApi, 6);
    sessionApi.state.commentDrafts = {
      'timestamp-6': 'stale draft that should be replaced'
    };

    vi.mocked(deps.storage.local.setMany).mockClear();
    native('pagehide', false);
    await vi.advanceTimersByTimeAsync(200);
    await waitForMockCalls(vi.mocked(deps.storage.local.setMany), 2);
    await flushMutationWork();
    const latestCandidate = await readLatestVideoDraftCandidate(deps);
    expect(sessionApi.state.commentDrafts).toMatchObject({
      'timestamp-6': sixthDraft
    });
    expect(latestCandidate?.status).toBe('restorable');
    expect(latestCandidate?.payload.commentDrafts).toMatchObject({
      'timestamp-6': sixthDraft
    });

    sessionApi.cleanup();
    vi.useRealTimers();
  });

  it('keeps the session mounted when exact-key terminal removal fails after finalization', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
    const deps = createDependencies();
    const view = createView();
    let mountedCallbacks: VideoPanelCallbacks | null = null;
    deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
      mountedCallbacks = callbacks;
      return view;
    });
    const session = new VideoSession(document, deps);
    const sessionApi = toSessionTestApi(session);

    await session.start();
    Object.defineProperty(requireVideoElement(), 'currentTime', {
      value: 42,
      configurable: true
    });
    await sessionApi.handleAddCapture();

    const draftIndex = await readDraftIndex(deps);
    const currentEntry = draftIndex?.entries.find(
      (entry) => entry.mode === 'video' && entry.status === 'active'
    );
    if (!currentEntry) {
      throw new Error('expected an active current draft');
    }
    const currentDraftKey = currentEntry.key;
    const currentDraft = await readStoredVideoDraft(deps, currentDraftKey);
    if (!currentDraft) {
      throw new Error('expected the active current draft record');
    }
    const passthroughRemove = vi.mocked(deps.storage.local.remove).getMockImplementation();
    if (!passthroughRemove) {
      throw new Error('expected storage remove implementation');
    }
    vi.mocked(deps.storage.local.remove).mockImplementation(async (...args) => {
      const [value] = args;
      if (removalCallIncludesKey(value, currentDraftKey)) {
        throw new Error('remove current exact key after terminal cancel failed');
      }
      return await passthroughRemove(...args);
    });

    requireMountedPanelCallbacks(mountedCallbacks).onCancel();
    await waitForMockCalls(vi.mocked(deps.storage.local.remove));

    expect(view.destroy).not.toHaveBeenCalled();
    expect(isVideoSessionActive(document)).toBe(true);
    expect(await readDraftIndex(deps)).toMatchObject({
      entries: [],
      pendingRemovals: [expect.objectContaining({ key: currentDraftKey })]
    });
    await expect(deps.storage.local.get(currentDraftKey)).resolves.toMatchObject({
      key: currentDraftKey
    });

    vi.mocked(deps.storage.local.remove).mockImplementation(passthroughRemove);
    sessionApi.cleanup();
    vi.useRealTimers();
  });

  it('terminalizes and removes exactly the restored identity on cancel', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
    const deps = createDependencies();
    const view = createView();
    let mountedCallbacks: VideoPanelCallbacks | null = null;
    deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
      mountedCallbacks = callbacks;
      return view;
    });
    const repository = createSessionDraftRepository(deps.storage.local);
    const restoredDraft = createVideoSessionDraftEnvelope({
      draftId: 'restored-draft',
      pageUrl: document.location.href,
      pageTitle: 'Restored title',
      updatedAt: 2_000_000_000_100,
      status: 'restorable',
      payload: buildVideoSessionDraftPayload({
        captures: [
          {
            kind: 'timestamp',
            id: 'ts-1',
            timeSec: 42,
            url: 'https://video.example/watch?t=42',
            comment: 'restored note',
            createdAt: 2_000_000_000_100
          }
        ],
        commentDrafts: {},
        platform: 'bilibili',
        videoId: 'BV1xx411c7mD',
        videoTitle: 'Restored title',
        videoUrl: document.location.href,
        canonicalUrl: document.location.href
      })
    });
    await repository.save(restoredDraft);
    const restoredDraftKey = createSessionDraftStorageKey({
      mode: 'video',
      pageKey: restoredDraft.pageKey,
      draftId: restoredDraft.draftId
    });
    const session = new VideoSession(document, deps);
    await session.start();
    await requirePromise(
      requireMountedPanelCallbacks(mountedCallbacks).onSubmitCaptureEdit('ts-1', 'committed note')
    );

    const beforeCancel = await listVideoDraftCandidates(deps, document.location.href, null);
    expect(beforeCancel).toHaveLength(1);
    const currentDraft = beforeCancel[0];
    if (!currentDraft) {
      throw new Error('expected the restored draft');
    }
    const currentDraftKey = createSessionDraftStorageKey({
      mode: 'video',
      pageKey: currentDraft.pageKey,
      draftId: currentDraft.draftId
    });

    expect(currentDraftKey).toBe(restoredDraftKey);
    requireMountedPanelCallbacks(mountedCallbacks).onCancel();
    await waitForMockCalls(view.destroy);

    expect(view.destroy).toHaveBeenCalledTimes(1);
    expect(isVideoSessionActive(document)).toBe(false);
    await expect(loadLatestVideoDraft(deps)).resolves.toBeNull();
    await expect(listVideoDraftCandidates(deps, document.location.href, null)).resolves.toEqual([]);
    expect(await readDraftIndex(deps)).toMatchObject({ entries: [], pendingRemovals: [] });
    await expect(readStoredVideoDraft(deps, currentDraftKey)).resolves.toBeUndefined();
    await expect(readStoredVideoDraft(deps, restoredDraftKey)).resolves.toBeUndefined();

    vi.useRealTimers();
  });

  it('preserves same-page other-owner drafts after cancel when the current exact-key cleanup fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
    const previousChrome = globalThis.chrome;
    const currentOwner: SessionDraftOwnerContext = { tabId: 11, windowId: 1, frameId: 0 };
    const otherOwner: SessionDraftOwnerContext = { tabId: 22, windowId: 2, frameId: 0 };
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: {
          sendMessage: vi.fn(
            (message: object | null, callback?: (response: TabContextProbeResponse) => void) => {
              if (isTabContextProbeMessage(message)) {
                callback?.({ success: true, active: true });
                return;
              }
              callback?.({ success: true, ...currentOwner });
            }
          )
        }
      }
    });
    configureSessionDraftRuntimeMessenger(<TResult = unknown>(message: unknown) => {
      if (isTabContextProbeMessage(message as object | null)) {
        return Promise.resolve({ success: true, active: true } as TResult);
      }
      return Promise.resolve({ success: true, ...currentOwner } as TResult);
    });
    const deps = createDependencies();
    const view = createView();
    let mountedCallbacks: VideoPanelCallbacks | null = null;
    deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
      mountedCallbacks = callbacks;
      return view;
    });
    const repository = createSessionDraftRepository(deps.storage.local);
    const existing = createVideoSessionDraftEnvelope({
      draftId: 'existing-draft',
      pageUrl: document.location.href,
      pageTitle: 'Existing title',
      updatedAt: 2_000_000_000_050,
      status: 'active',
      payload: buildVideoSessionDraftPayload({
        captures: [],
        commentDrafts: {},
        platform: 'bilibili',
        videoId: 'BV1xx411c7mD',
        videoTitle: 'Existing title',
        videoUrl: document.location.href,
        canonicalUrl: document.location.href
      })
    });
    await repository.save(existing, { ownerContext: otherOwner });
    const session = new VideoSession(document, deps);
    const sessionApi = toSessionTestApi(session);

    try {
      await session.start();
      const video = requireVideoElement();
      Object.defineProperty(video, 'currentTime', { value: 42, configurable: true });
      await sessionApi.handleAddCapture();
      const beforeCancel = await listVideoDraftCandidates(deps, document.location.href, null);
      expect(beforeCancel).toHaveLength(2);
      const currentDraft = beforeCancel.find((candidate) => candidate.draftId !== 'existing-draft');
      if (!currentDraft) {
        throw new Error('expected a current draft to exist before cancel');
      }
      const currentDraftKey = createSessionDraftStorageKey({
        mode: 'video',
        pageKey: currentDraft.pageKey,
        draftId: currentDraft.draftId
      });
      const passthroughRemove = vi.mocked(deps.storage.local.remove).getMockImplementation();
      if (!passthroughRemove) {
        throw new Error('expected storage remove implementation');
      }
      vi.mocked(deps.storage.local.remove).mockImplementation(async (...args) => {
        const [value] = args;
        if (removalCallIncludesKey(value, currentDraftKey)) {
          throw new Error('keep current key to verify terminal suppression');
        }
        return await passthroughRemove(...args);
      });

      requireMountedPanelCallbacks(mountedCallbacks).onCancel();
      await vi.waitFor(async () => {
        expect(await readDraftIndex(deps)).toMatchObject({
          pendingRemovals: [expect.objectContaining({ key: currentDraftKey })]
        });
      });
      expect(view.destroy).not.toHaveBeenCalled();
      expect(isVideoSessionActive(document)).toBe(true);
      await expect(deps.storage.local.get(currentDraftKey)).resolves.toMatchObject({
        key: currentDraftKey
      });

      vi.mocked(deps.storage.local.remove).mockImplementation(passthroughRemove);
      requireMountedPanelCallbacks(mountedCallbacks).onCancel();
      await vi.waitFor(() => expect(view.destroy).toHaveBeenCalledOnce());

      const afterCancel = await listVideoDraftCandidates(deps, document.location.href, null);
      expect(afterCancel).toHaveLength(1);
      expect(afterCancel[0]?.draftId).toBe('existing-draft');
      await expect(loadLatestVideoDraft(deps, document.location.href, null)).resolves.toMatchObject(
        {
          draftId: 'existing-draft'
        }
      );
      expect(
        createSessionDraftStorageKey({
          mode: 'video',
          pageKey: afterCancel[0]!.pageKey,
          draftId: afterCancel[0]!.draftId
        })
      ).toBe(
        createSessionDraftStorageKey({
          mode: 'video',
          pageKey: existing.pageKey,
          draftId: existing.draftId
        })
      );
      const draftIndex = await readDraftIndex(deps);
      if (!draftIndex) {
        throw new Error('Expected session draft index');
      }
      expect(draftIndex.entries).toEqual([
        expect.objectContaining({ draftId: 'existing-draft', status: 'active' })
      ]);
      await expect(readStoredVideoDraft(deps, currentDraftKey)).resolves.toBeUndefined();
    } finally {
      configureSessionDraftRuntimeMessenger(null);
      sessionApi.cleanup();
      if (previousChrome === undefined) {
        Reflect.deleteProperty(globalThis, 'chrome');
      } else {
        Object.defineProperty(globalThis, 'chrome', {
          configurable: true,
          value: previousChrome
        });
      }
      vi.useRealTimers();
    }
  });

  it('rolls back capture comment edits and restores the previous draft when saving fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
    const deps = createDependencies();
    const view = createView();
    let mountedCallbacks: VideoPanelCallbacks | null = null;
    deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
      mountedCallbacks = callbacks;
      return view;
    });
    const session = new VideoSession(document, deps);
    const sessionApi = toSessionTestApi(session);

    await session.start();
    vi.mocked(deps.storage.local.setMany).mockRejectedValueOnce(new Error('save failed'));
    sessionApi.state.captures = [
      {
        kind: 'timestamp',
        id: 'timestamp-1',
        timeSec: 42,
        comment: 'original note',
        url: 'https://video.example/watch?t=42',
        createdAt: 1
      }
    ];
    sessionApi.state.commentDrafts = {
      'timestamp-1': 'panel draft note'
    };
    view.setCaptures.mockClear();
    view.stopEditing.mockClear();
    view.updateHint.mockClear();

    await requirePromise(
      requireMountedPanelCallbacks(mountedCallbacks).onSubmitCaptureEdit(
        'timestamp-1',
        'edited note'
      )
    );

    expect(sessionApi.state.captures[0]).toMatchObject({ comment: 'original note' });
    expect(sessionApi.state.commentDrafts).toEqual({
      'timestamp-1': 'panel draft note'
    });
    const panelCaptures = view.setCaptures.mock.calls.at(-1)?.[0] as
      | Array<{ comment?: string }>
      | undefined;
    expect(panelCaptures?.[0]).toMatchObject({ comment: 'original note' });
    expect(view.stopEditing).not.toHaveBeenCalled();
    expect(view.updateHint).toHaveBeenCalledWith(DEFAULT_SESSION_MESSAGES.hintFailure);

    sessionApi.cleanup();
    vi.useRealTimers();
  });

  it.each([
    { queued: false, fail: false, latest: 'Still typing' },
    { queued: false, fail: true, latest: 'Still typing' },
    { queued: true, fail: true, latest: 'Still typing' },
    { queued: true, fail: false, latest: 'First' },
    { queued: true, fail: false, latest: '' },
    { queued: true, fail: false, latest: 'First', blur: true },
    { queued: true, fail: false, latest: 'Still typing', blur: true },
    { queued: true, fail: false, latest: 'First', blur: true, rejectSecond: true },
    { queued: true, fail: false, latest: 'Still typing', blur: true, rejectSecond: true },
    { queued: true, fail: false, latest: 'Second', tail: ['First'], blur: true },
    { queued: true, fail: false, latest: '', tail: ['', 'Third', 'First'], blur: true },
    { queued: true, fail: false, latest: 'Second', tail: ['First'], blur: false },
    { queued: true, fail: false, latest: 'Third', tail: ['Third'], blur: true, rejectLast: true }
  ])(
    'preserves newer video input "$latest" (queued $queued, failure $fail, blur $blur, rejected second $rejectSecond, tail $tail, reject last $rejectLast)',
    async ({ queued, fail, latest, blur, rejectSecond, tail, rejectLast }) => {
      vi.useFakeTimers();
      const deps = createDependencies({ commentEditorAutoPause: true });
      deps.viewFactory = createVideoPanelViewFactory();
      const session = new VideoSession(document, deps);
      const api = toSessionTestApi(session);
      const video = requireVideoElement();
      let paused = false;
      Object.defineProperty(video, 'paused', { configurable: true, get: () => paused });
      const pause = vi.spyOn(video, 'pause').mockImplementation(() => {
        paused = true;
      });
      const play = vi.spyOn(video, 'play').mockImplementation(() => {
        paused = false;
        return Promise.resolve();
      });
      const messages = getSessionDraftMessageFixture(deps);
      let delayed: ReturnType<typeof messages.deferNext> | undefined;
      try {
        await session.start();
        await api.addCurrentTimestamp('button', { beginEditing: false, comment: 'Original' });
        const field = document
          .getElementById('aiob-video-panel')
          ?.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-capture-input]');
        const id = field?.dataset.captureInput;
        if (!field || !id) throw new Error('Missing timestamp input');
        field.focus();
        expect(paused).toBe(true);
        const type = (text: string) => {
          field.value = text;
          field.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const enter = async () => {
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await flushMutationWork();
        };
        delayed = messages.deferNext('save');
        type('First');
        await enter();
        expect(api.state.saving).toBe(true);
        if (queued) {
          type('Second');
          await enter();
        }
        for (const next of tail ?? []) {
          type(next);
          await enter();
        }
        type(latest);
        if (blur) field.blur();
        if (rejectLast) {
          messages.deferNext('save').resolve();
          messages.rejectNext('save', new Error('Last queued edit rejected'));
        }
        if (rejectSecond) messages.rejectNext('save', new Error('Second save rejected'));
        if (fail) delayed.reject(new Error('Save failed'));
        else delayed.resolve();
        await api.mutationCoordinator.waitForIdle();
        await vi.advanceTimersByTimeAsync(250);
        const saved = readVideoDraftPayload(await loadLatestVideoDraft(deps));
        expect(field.isConnected).toBe(true);
        expect(field.value).toBe(latest);
        if (rejectLast) {
          expect(api.state.captures[0].comment).toBe('Second');
          expect(saved?.captures[0]?.comment).toBe('Second');
        } else if (rejectSecond) {
          expect(api.state.captures[0].comment).toBe('First');
          expect(saved?.captures[0]?.comment).toBe('First');
        } else {
          expect.soft(api.state.commentDrafts?.[id]).toBe(latest);
          expect.soft(saved?.commentDrafts?.[id]).toBe(latest);
          expect
            .soft(saved?.captures[0]?.comment)
            .toBe(tail?.at(-1) ?? (queued ? 'Second' : fail ? 'Original' : 'First'));
        }
        if (blur) expect(play).toHaveBeenCalledOnce();
        else expect.soft(play).not.toHaveBeenCalled();
        if (blur) field.focus();
        await enter();
        await api.mutationCoordinator.waitForIdle();
        const committed = readVideoDraftPayload(await loadLatestVideoDraft(deps));
        expect.soft(committed?.captures[0]?.comment).toBe(latest);
        expect.soft(committed?.commentDrafts?.[id]).toBeUndefined();
        expect(play).toHaveBeenCalledTimes(blur ? 2 : 1);
      } finally {
        delayed?.resolve();
        api.cleanup();
        pause.mockRestore();
        play.mockRestore();
        vi.useRealTimers();
      }
    }
  );

  it('queues add timestamp mutations while a draft-mode user save is in flight', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
    const deferredSave = createDeferred<void>();
    const deps = createDependencies();
    const view = createView();
    let mountedCallbacks: VideoPanelCallbacks | null = null;
    deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
      mountedCallbacks = callbacks;
      return view;
    });
    const session = new VideoSession(document, deps);
    const sessionApi = toSessionTestApi(session);

    await session.start();
    sessionApi.state.captures = [
      {
        kind: 'timestamp',
        id: 'timestamp-1',
        timeSec: 42,
        comment: 'original note',
        url: 'https://video.example/watch?t=42',
        createdAt: 1
      }
    ];
    Object.defineProperty(requireVideoElement(), 'currentTime', {
      value: 52,
      configurable: true
    });
    const passthroughSetMany = vi.mocked(deps.storage.local.setMany).getMockImplementation();
    if (!passthroughSetMany) throw new Error('expected storage setMany implementation');
    vi.mocked(deps.storage.local.setMany).mockClear();
    vi.mocked(deps.storage.local.setMany).mockImplementationOnce(async (...args) => {
      await deferredSave.promise;
      await passthroughSetMany(...args);
    });

    const callbacks = requireMountedPanelCallbacks(mountedCallbacks);
    const submitPromise = requirePromise(
      callbacks.onSubmitCaptureEdit('timestamp-1', 'edited note')
    );
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();

    expect(sessionApi.state.saving).toBe(true);

    const addPromise = sessionApi.addCurrentTimestamp('button', { beginEditing: false });
    await waitForMockCalls(vi.mocked(deps.storage.local.setMany));

    expect(deps.storage.local.setMany).toHaveBeenCalledTimes(1);
    expect(sessionApi.state.captures).toHaveLength(1);

    deferredSave.resolve();
    await submitPromise;
    await addPromise;

    expect(vi.mocked(deps.storage.local.setMany).mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(sessionApi.state.captures).toHaveLength(2);
    expect(sessionApi.state.captures[1]).toMatchObject({
      kind: 'timestamp',
      timeSec: 52
    });
    expect(sessionApi.state.saving).toBe(false);

    sessionApi.cleanup();
    vi.useRealTimers();
  });

  it('keeps consecutive capture edits in the claimed draft without retiring the active key', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
    const deps = createDependencies();
    const view = createView();
    let mountedCallbacks: VideoPanelCallbacks | null = null;
    deps.viewFactory.createView = vi.fn((callbacks: VideoPanelCallbacks) => {
      mountedCallbacks = callbacks;
      return view;
    });
    const repository = createSessionDraftRepository(deps.storage.local);
    const restoredDraft = createVideoSessionDraftEnvelope({
      draftId: 'restored-draft',
      pageUrl: document.location.href,
      pageTitle: 'Restored title',
      updatedAt: 2_000_000_000_100,
      status: 'restorable',
      payload: buildVideoSessionDraftPayload({
        captures: [
          {
            kind: 'timestamp',
            id: 'ts-1',
            timeSec: 42,
            url: 'https://video.example/watch?t=42',
            comment: 'restored note',
            createdAt: 2_000_000_000_100
          }
        ],
        commentDrafts: {},
        platform: 'bilibili',
        videoId: 'BV1xx411c7mD',
        videoTitle: 'Restored title',
        videoUrl: document.location.href,
        canonicalUrl: document.location.href
      })
    });
    await repository.save(restoredDraft);
    const restoredDraftKey = createSessionDraftStorageKey({
      mode: 'video',
      pageKey: restoredDraft.pageKey,
      draftId: restoredDraft.draftId
    });
    const passthroughRemove = vi.mocked(deps.storage.local.remove).getMockImplementation();
    if (!passthroughRemove) {
      throw new Error('expected storage remove implementation');
    }
    let failCleanup = true;
    vi.mocked(deps.storage.local.remove).mockImplementation(async (...args) => {
      const [value] = args;
      if (failCleanup && removalCallIncludesKey(value, restoredDraftKey)) {
        failCleanup = false;
        throw new Error('cleanup failed after durable save');
      }
      return await passthroughRemove(...args);
    });

    const session = new VideoSession(document, deps);
    const sessionApi = toSessionTestApi(session);

    await session.start();
    view.stopEditing.mockClear();
    view.updateHint.mockClear();

    const callbacks = requireMountedPanelCallbacks(mountedCallbacks);
    await requirePromise(callbacks.onSubmitCaptureEdit('ts-1', 'committed note'));

    expect(sessionApi.state.captures[0]).toMatchObject({ comment: 'committed note' });
    expect(view.stopEditing).toHaveBeenCalledWith('ts-1');
    expect(view.updateHint.mock.calls.map(([message]) => message)).not.toContain(
      DEFAULT_SESSION_MESSAGES.hintFailure
    );
    expect(await readDraftIndex(deps)).toMatchObject({ pendingRemovals: [] });
    expect(await readStoredVideoDraft(deps, restoredDraftKey)).toMatchObject({
      payload: { captures: [{ comment: 'committed note' }] }
    });
    view.stopEditing.mockClear();
    await requirePromise(callbacks.onSubmitCaptureEdit('ts-1', 'committed note v2'));

    expect(sessionApi.state.captures[0]).toMatchObject({ comment: 'committed note v2' });
    expect(view.stopEditing).toHaveBeenCalledWith('ts-1');
    const draftIdsAfterRetry = (
      await listVideoDraftCandidates(deps, document.location.href, null)
    ).map((candidate) => candidate.draftId);
    expect(draftIdsAfterRetry).toEqual(['restored-draft']);
    expect(await readStoredVideoDraft(deps, restoredDraftKey)).toMatchObject({
      payload: { captures: [{ comment: 'committed note v2' }] }
    });
    expect(failCleanup).toBe(true);
    expect(await readDraftIndex(deps)).toMatchObject({ pendingRemovals: [] });
    expect(
      vi
        .mocked(deps.storage.local.remove)
        .mock.calls.filter(([value]) => removalCallIncludesKey(value, restoredDraftKey))
    ).toHaveLength(0);

    sessionApi.cleanup();
    vi.useRealTimers();
  });
});
