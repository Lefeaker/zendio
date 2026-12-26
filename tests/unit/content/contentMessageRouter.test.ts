/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createContentMessageRouter } from '@content/runtime/contentMessageRouter';
import { deriveClipAnalyticsSource } from '@content/runtime/contentMessageHandlers';
import {
  SESSION_DRAFT_OWNER_PROBE_MESSAGE_TYPE,
  SessionDraftOwnerProbeRequestSchema,
  createSessionDraftStorageKey
} from '@shared/sessionDrafts/keys';
import { SHOW_SUPPORT_PROMPT } from '@shared/types/clip';
import { SHOW_LOCAL_VAULT_PERMISSION_PROMPT } from '@shared/types/localVaultPermission';

function createRouter(overrides: Partial<Parameters<typeof createContentMessageRouter>[0]> = {}) {
  return createContentMessageRouter({
    document,
    window,
    messaging: { addListener: vi.fn(() => () => undefined), send: vi.fn() },
    supportPrompt: { show: vi.fn() },
    localVaultPermissionPrompt: { request: vi.fn() },
    setClipMode: vi.fn(),
    runClip: vi.fn(),
    selectionController: {
      handleVideoSelectionClip: vi.fn(),
      handleVideoSelectionClipFromData: vi.fn()
    },
    createVideoSession: vi.fn(),
    isVideoSessionActive: vi.fn(() => false),
    getVideoSession: vi.fn(() => null),
    resolveActiveSelection: vi.fn(() => null),
    restoreSelectionFromSnapshot: vi.fn(() => null),
    getLastSelectionSnapshot: vi.fn(() => null),
    clearLastSelectionSnapshot: vi.fn(),
    ...overrides
  });
}

function createSelectionStub(range: Range): Selection {
  const selection = window.getSelection();
  if (!selection) {
    throw new Error('Selection API unavailable');
  }
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

describe('contentMessageRouter', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('validates only owner probes and rejects malformed probes before dispatching actions', () => {
    const parse = vi.spyOn(SessionDraftOwnerProbeRequestSchema, 'safeParse');
    const runClip = vi.fn();
    const router = createRouter({ runClip });
    try {
      router.handleMessage({ type: 'unrelated' }, {});
      expect(parse).not.toHaveBeenCalled();
      const probe = {
        type: SESSION_DRAFT_OWNER_PROBE_MESSAGE_TYPE,
        key: createSessionDraftStorageKey({ mode: 'reader', pageKey: 'page', draftId: 'one' }),
        leaseId: 'lease',
        probeId: 'test'
      };
      expect(router.handleMessage(probe, {})).toEqual({ probeId: 'test', active: false });
      expect(router.handleMessage({ ...probe, action: 'clipSelection' }, {})).toBeUndefined();
      expect(runClip).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('routes support prompt messages with normalized options', async () => {
    const supportPrompt = { show: vi.fn() };
    const router = createRouter({
      supportPrompt,
      localVaultPermissionPrompt: { request: vi.fn() }
    });

    await router.handleMessage(
      {
        type: SHOW_SUPPORT_PROMPT,
        vaultName: 'Main Vault',
        status: 'warning',
        errorMessage: 'send failed'
      },
      {}
    );

    expect(supportPrompt.show).toHaveBeenCalledWith({
      vaultName: 'Main Vault',
      status: 'warning',
      errorMessage: 'send failed'
    });
  });

  it('routes support progress messages with progress metadata', async () => {
    const supportPrompt = { show: vi.fn() };
    const router = createRouter({
      supportPrompt,
      localVaultPermissionPrompt: { request: vi.fn() }
    });

    await router.handleMessage(
      {
        type: SHOW_SUPPORT_PROMPT,
        status: 'progress',
        progress: {
          value: 64,
          label: '正在写入附件',
          message: {
            key: 'support.progress.attachmentWrite',
            values: { count: 1 },
            fallback: 'Writing attachment'
          }
        }
      },
      {}
    );

    expect(supportPrompt.show).toHaveBeenCalledWith({
      status: 'progress',
      progress: {
        value: 64,
        label: '正在写入附件',
        message: {
          key: 'support.progress.attachmentWrite',
          values: { count: 1 },
          fallback: 'Writing attachment'
        }
      }
    });
  });

  it('ignores support prompt messages with invalid descriptor payloads', async () => {
    const supportPrompt = { show: vi.fn() };
    const router = createRouter({
      supportPrompt,
      localVaultPermissionPrompt: { request: vi.fn() }
    });

    await router.handleMessage(
      {
        type: SHOW_SUPPORT_PROMPT,
        status: 'progress',
        progress: {
          value: 64,
          message: {
            key: 42,
            fallback: 'Writing attachment'
          }
        }
      },
      {}
    );

    expect(supportPrompt.show).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'waits for automatic restore before a manual video start (restored %s)',
    async (restored) => {
      const { trackDraftRestore } = await import('@content/runtime/contentSessionRegistry');
      let finish!: () => void;
      let active = false;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      trackDraftRestore(
        document,
        pending.then(() => {
          active = restored;
        })
      );
      const start = vi.fn().mockResolvedValue(undefined);
      const createVideoSession = vi.fn(() => ({ start }));
      const router = createRouter({
        createVideoSession,
        isVideoSessionActive: () => active,
        getVideoSession: () => (active ? { start } : null)
      });
      const result = router.handleMessage({ action: 'startVideoMode' }, {});
      const startsBeforeRestore = createVideoSession.mock.calls.length;
      finish();
      expect(await result).toEqual(
        restored ? { success: true, alreadyActive: true } : { success: true }
      );
      expect(startsBeforeRestore).toBe(0);
      expect(createVideoSession).toHaveBeenCalledTimes(restored ? 0 : 1);
      expect(start).toHaveBeenCalledTimes(restored ? 0 : 1);
    }
  );

  it('short-circuits startVideoMode when a session is already active', async () => {
    const createVideoSession = vi.fn();
    const router = createRouter({
      createVideoSession,
      isVideoSessionActive: vi.fn(() => true),
      getVideoSession: vi.fn(() => ({ start: vi.fn() }) as never)
    });

    const localVaultPermissionPrompt = {
      request: vi.fn().mockResolvedValue({ action: 'granted', permissionState: 'granted' })
    };
    const localVaultRouter = createRouter({ localVaultPermissionPrompt });

    await expect(
      localVaultRouter.handleMessage(
        {
          type: SHOW_LOCAL_VAULT_PERMISSION_PROMPT,
          folderId: 'folder-main',
          folderName: 'Blog',
          vaultName: 'blog'
        },
        {}
      )
    ).resolves.toEqual({ action: 'granted', permissionState: 'granted' });

    expect(localVaultPermissionPrompt.request).toHaveBeenCalledWith({
      type: SHOW_LOCAL_VAULT_PERMISSION_PROMPT,
      folderId: 'folder-main',
      folderName: 'Blog',
      vaultName: 'blog'
    });

    const result = await router.handleMessage({ action: 'startVideoMode' }, {});

    expect(result).toEqual({ success: true, alreadyActive: true });
    expect(createVideoSession).not.toHaveBeenCalled();
  });

  it('uses the saved snapshot when videoClipSelection has no live selection', async () => {
    const range = document.createRange();
    const textNode = document.createTextNode('saved selection');
    document.body.appendChild(textNode);
    range.setStart(textNode, 0);
    range.setEnd(textNode, textNode.textContent?.length ?? 0);

    const restoredSelection = {
      rangeCount: 1,
      isCollapsed: false
    } as Selection;
    const handleVideoSelectionClip = vi.fn().mockResolvedValue(undefined);
    const clearLastSelectionSnapshot = vi.fn();
    const snapshot = { range, root: document };
    const getLastSelectionSnapshot = vi.fn(() => snapshot);
    const restoreSelectionFromSnapshot = vi.fn(() => ({
      selection: restoredSelection,
      root: document
    }));

    const router = createRouter({
      selectionController: {
        handleVideoSelectionClip,
        handleVideoSelectionClipFromData: vi.fn()
      },
      restoreSelectionFromSnapshot,
      getLastSelectionSnapshot,
      clearLastSelectionSnapshot
    });

    const result = await router.handleMessage({ action: 'videoClipSelection' }, {});

    expect(restoreSelectionFromSnapshot).toHaveBeenCalledWith(snapshot);
    expect(handleVideoSelectionClip).toHaveBeenCalledWith(
      document,
      location.href,
      restoredSelection
    );
    expect(clearLastSelectionSnapshot).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ success: true });
  });

  it('forwards frame video selections to the top-level content script', async () => {
    const textNode = document.createTextNode('frame selection');
    document.body.appendChild(textNode);
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, textNode.textContent?.length ?? 0);

    const selection = createSelectionStub(range);
    const send = vi.fn().mockResolvedValue(undefined);
    const frameWindow = {
      top: {},
      getSelection: vi.fn(() => selection)
    } as unknown as Window;

    const router = createRouter({
      document,
      window: frameWindow,
      messaging: { addListener: vi.fn(() => () => undefined), send },
      selectionController: {
        handleVideoSelectionClip: vi.fn(),
        handleVideoSelectionClipFromData: vi.fn()
      }
    });

    const result = await router.handleMessage({ action: 'videoClipSelection', frameId: 3 }, {});

    expect(send).toHaveBeenCalledWith({
      type: 'AIIOB_FORWARD_VIDEO_SELECTION',
      payload: {
        selectedHtml: 'frame selection',
        selectedText: 'frame selection',
        sourceUrl: location.href
      }
    });
    expect(selection.rangeCount).toBe(0);
    expect(result).toEqual({ success: true, forwarded: true });
  });

  it('returns a failure when frame video selection forwarding fails', async () => {
    const textNode = document.createTextNode('frame selection');
    document.body.appendChild(textNode);
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, textNode.textContent?.length ?? 0);

    const selection = createSelectionStub(range);
    const send = vi.fn().mockRejectedValue(new Error('bridge failed'));
    const frameWindow = {
      top: {},
      getSelection: vi.fn(() => selection)
    } as unknown as Window;

    const router = createRouter({
      document,
      window: frameWindow,
      messaging: { addListener: vi.fn(() => () => undefined), send },
      selectionController: {
        handleVideoSelectionClip: vi.fn(),
        handleVideoSelectionClipFromData: vi.fn()
      }
    });

    const result = await router.handleMessage({ action: 'videoClipSelection', frameId: 3 }, {});

    expect(send).toHaveBeenCalledWith({
      type: 'AIIOB_FORWARD_VIDEO_SELECTION',
      payload: {
        selectedHtml: 'frame selection',
        selectedText: 'frame selection',
        sourceUrl: location.href
      }
    });
    expect(selection.rangeCount).toBe(1);
    expect(result).toEqual({ success: false, error: 'bridge failed' });
  });

  it('ignores unknown messages without route side effects', async () => {
    const supportPrompt = { show: vi.fn() };
    const localVaultPermissionPrompt = { request: vi.fn() };
    const setClipMode = vi.fn();
    const runClip = vi.fn();
    const router = createRouter({
      supportPrompt,
      localVaultPermissionPrompt,
      setClipMode,
      runClip
    });

    const result = await router.handleMessage({ action: 'unknownAction' }, {});

    expect(result).toBeUndefined();
    expect(supportPrompt.show).not.toHaveBeenCalled();
    expect(localVaultPermissionPrompt.request).not.toHaveBeenCalled();
    expect(setClipMode).not.toHaveBeenCalled();
    expect(runClip).not.toHaveBeenCalled();
  });

  it('derives truthful analytics source values for clip actions', () => {
    expect(deriveClipAnalyticsSource({ action: 'clipFull' })).toBe('toolbar');
    expect(deriveClipAnalyticsSource({ action: 'clipFull', tabId: 21, frameId: 0 })).toBe('menu');
    expect(deriveClipAnalyticsSource({ action: 'clipSelection', tabId: 56, frameId: 0 })).toBe(
      'menu'
    );
    expect(deriveClipAnalyticsSource({ action: 'clipSelection' })).toBe('unknown');
    expect(deriveClipAnalyticsSource({ action: 'clipFull', analyticsSource: 'unknown' })).toBe(
      'unknown'
    );
    expect(deriveClipAnalyticsSource({ action: 'clipFull', analyticsSource: 'popup-button' })).toBe(
      'toolbar'
    );
    expect(deriveClipAnalyticsSource({ action: 'startVideoMode' })).toBeNull();
  });
});
