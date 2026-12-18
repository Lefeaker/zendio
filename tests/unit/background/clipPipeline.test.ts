import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AppError } from '@shared/errors';
import type { TabsBoundaryErrorCode } from '../../../src/platform/interfaces/tabs';
import { ErrorSeverity } from '@shared/errors';
import {
  SHOW_LOCAL_VAULT_PERMISSION_PROMPT,
  SHOW_SUPPORT_PROMPT,
  type ClipResultMessage
} from '@shared/types';
import {
  createAppError,
  createClipResultMessage as createMessage,
  getOptionsMock,
  isPromptSuppressedMock,
  notifyFailureMock,
  notifySuccessMock,
  notifyWarningMock,
  resetClipPipelineHarnessMocks,
  sendMessageMock,
  suppressPromptMock,
  type ClipProcessingHooksWithPermission,
  type ClipProcessingHooksWithProgress
} from './clipTestHarness';

const processClipPayloadMock = vi.fn();

vi.mock('../../../src/background/application/clipProcessor', async () => ({
  ...(await vi.importActual<typeof import('../../../src/background/application/clipProcessor')>(
    '../../../src/background/application/clipProcessor'
  )),
  processClipPayload: processClipPayloadMock
}));

describe('background clipPipeline', () => {
  beforeEach(() => {
    vi.resetModules();
    resetClipPipelineHarnessMocks(processClipPayloadMock);
  });

  async function loadPipeline() {
    const module = await import('../../../src/background/pipelines/clipPipeline');
    return {
      handleClipResult: module.handleClipResult,
      dependencies: module.createClipPipelineDependencies({
        sendMessage: sendMessageMock
      })
    };
  }

  it('writes markdown to selected vault and notifies success', async () => {
    processClipPayloadMock.mockResolvedValue({
      filePath: 'Articles/foo.md',
      vaultName: 'Secondary Vault',
      restVault: 'Secondary',
      destination: 'vault',
      storageTarget: 'rest-api',
      classification: {
        status: 'success' as const,
        fallbackReason: undefined,
        errorDetail: undefined,
        topics: [],
        tags: []
      }
    });

    const { handleClipResult, dependencies } = await loadPipeline();
    const reply = await handleClipResult(createMessage(), undefined, dependencies);
    expect(reply).toEqual({ success: true, outcome: 'saved', filePath: 'Articles/foo.md' });

    expect(notifySuccessMock).toHaveBeenCalledWith('Articles/foo.md', {
      vaultName: 'Secondary Vault',
      storageTarget: 'rest-api',
      localFolderName: undefined,
      fallbackReason: undefined
    });
    expect(notifyFailureMock).not.toHaveBeenCalled();
    expect(notifyWarningMock).not.toHaveBeenCalled();
    expect(processClipPayloadMock).toHaveBeenCalled();
  });

  it('returns a confirmed failure when the writer rejects instead of acknowledging success', async () => {
    processClipPayloadMock.mockRejectedValue(new Error('write refused'));
    const { handleClipResult, dependencies } = await loadPipeline();
    await expect(handleClipResult(createMessage(), 11, dependencies)).resolves.toMatchObject({
      success: false
    });
    expect(notifyFailureMock).toHaveBeenCalledTimes(1);
    expect(notifySuccessMock).not.toHaveBeenCalled();
  });

  it.each<'failure' | 'warning'>(['failure', 'warning'])(
    'keeps diagnostic data out of every %s content message',
    async (status) => {
      const diagnostic: AppError = {
        ...createAppError(),
        code: 'PRIVATE_CODE',
        message: '/private/note.md',
        userMessage: 'PRIVATE_BODY',
        userMessageDescriptor: { key: 'PRIVATE_KEY', values: { secret: 'PRIVATE_VALUE' } },
        context: { url: 'https://private.example/article', filePath: '/private/note.md' },
        cause: new Error('PRIVATE_CAUSE')
      };
      if (status === 'failure') processClipPayloadMock.mockRejectedValue(diagnostic);
      else
        processClipPayloadMock.mockResolvedValue({
          filePath: 'Articles/foo.md',
          destination: 'downloads',
          classificationWarning: diagnostic,
          classification: {
            status: 'fallback',
            fallbackReason: 'error',
            errorDetail: diagnostic,
            topics: [],
            tags: []
          }
        });
      const { handleClipResult, dependencies } = await loadPipeline();
      const result = await handleClipResult(createMessage(), 11, dependencies);
      await vi.waitFor(() =>
        expect(sendMessageMock).toHaveBeenCalledWith(11, expect.objectContaining({ status }))
      );
      expect(JSON.stringify([result, sendMessageMock.mock.calls])).not.toMatch(/private|PRIVATE/);
      expect(status === 'warning' ? notifyWarningMock : notifyFailureMock).toHaveBeenCalledWith(
        diagnostic
      );
    }
  );

  it('emits progress updates while processing clip results', async () => {
    processClipPayloadMock.mockImplementation(
      (_payload, hooks: ClipProcessingHooksWithProgress) => {
        hooks.onProgress({
          value: 82,
          message: {
            key: 'supportProgressWritingNote',
            fallback: 'Writing note'
          }
        });
        return Promise.resolve({
          filePath: 'Articles/foo.md',
          vaultName: 'Secondary Vault',
          restVault: 'Secondary',
          destination: 'vault',
          storageTarget: 'rest-api',
          classification: {
            status: 'success' as const,
            fallbackReason: undefined,
            errorDetail: undefined,
            topics: [],
            tags: []
          }
        });
      }
    );

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), 11, dependencies);

    expect(sendMessageMock).toHaveBeenNthCalledWith(
      1,
      11,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'progress',
        progress: {
          value: 40,
          message: {
            key: 'supportProgressReceivingClipContent',
            fallback: 'Receiving clip content'
          },
          variant: 'progress'
        }
      })
    );
    expect(sendMessageMock).toHaveBeenCalledWith(11, {
      type: SHOW_SUPPORT_PROMPT,
      status: 'progress',
      progress: {
        value: 82,
        message: {
          key: 'supportProgressWritingNote',
          fallback: 'Writing note'
        },
        variant: 'progress'
      }
    });
    expect(sendMessageMock).toHaveBeenLastCalledWith(
      11,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'success',
        savedPath: 'Articles/foo.md',
        vaultName: 'Secondary Vault',
        progress: expect.objectContaining({ value: 100, variant: 'success' })
      })
    );
  });

  it.each([
    ['Notes/clip (1).md', 'Notes/clip (1).md'],
    ['/private/Downloads/clip (2).md', 'clip (2).md'],
    ['C:\\Users\\private\\clip.md', 'clip.md'],
    ['../../private/clip.md', 'clip.md']
  ])(
    'shows the acknowledged download without a private root for %s',
    async (filePath, savedPath) => {
      processClipPayloadMock.mockResolvedValue({
        filePath,
        destination: 'downloads',
        storageTarget: 'downloads',
        classification: { status: 'success', topics: [], tags: [] }
      });
      const { handleClipResult, dependencies } = await loadPipeline();
      await handleClipResult(createMessage(), 11, dependencies);
      expect(sendMessageMock).toHaveBeenLastCalledWith(
        11,
        expect.objectContaining({ status: 'success', savedPath, vaultName: 'Downloads' })
      );
      expect(JSON.stringify(sendMessageMock.mock.calls)).not.toContain('private');
    }
  );

  it('rejects payloads without markdown', async () => {
    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage({ markdown: undefined }), undefined, dependencies);

    await vi.waitFor(() => expect(notifyFailureMock).toHaveBeenCalled());
    expect(notifyFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'EXTRACTION_CONTENT_NO_MARKDOWN',
        domain: 'extraction'
      })
    );
    expect(processClipPayloadMock).not.toHaveBeenCalled();
  });

  it('notifies failure when writing to vault throws and falls back to configured vault name', async () => {
    processClipPayloadMock.mockRejectedValue(new Error('network'));
    getOptionsMock.mockResolvedValue({
      rest: { vault: 'FallbackVault' }
    });

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), 42, dependencies);

    await vi.waitFor(() => expect(notifyFailureMock).toHaveBeenCalled());
    expect(processClipPayloadMock).toHaveBeenCalled();
    expect(sendMessageMock).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'failure',
        vaultName: 'FallbackVault'
      })
    );
  });

  it('emits warning notification and support prompt when classification degrades', async () => {
    const warning = createAppError();
    processClipPayloadMock.mockResolvedValue({
      filePath: 'Articles/foo.md',
      vaultName: 'Secondary Vault',
      restVault: 'Secondary',
      destination: 'vault',
      storageTarget: 'rest-api',
      classificationWarning: warning,
      classification: {
        status: 'fallback' as const,
        fallbackReason: 'error' as const,
        errorDetail: warning,
        topics: [],
        tags: []
      }
    });

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), 7, dependencies);

    expect(notifySuccessMock).toHaveBeenCalledWith('Articles/foo.md', {
      vaultName: 'Secondary Vault',
      storageTarget: 'rest-api',
      localFolderName: undefined,
      fallbackReason: undefined
    });
    expect(notifyWarningMock).toHaveBeenCalledWith(warning);
    expect(sendMessageMock).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'warning',
        vaultName: 'Secondary Vault',
        error: {
          code: 'CLIP_CLASSIFICATION_WARNING',
          message: 'CLIP_CLASSIFICATION_WARNING',
          domain: 'background',
          severity: ErrorSeverity.WARNING,
          recoverable: true,
          userMessageDescriptor: { key: 'supportPromptStatusWarning' }
        }
      })
    );
  });

  it('keeps local-vault diagnostics in background and sends a safe unknown descriptor to content', async () => {
    const localVaultError: AppError = {
      code: 'LOCAL_VAULT_WRITE_FAILED',
      domain: 'background',
      message: 'Local vault write failed: Articles/test.md',
      severity: ErrorSeverity.ERROR,
      recoverable: true,
      userMessageDescriptor: {
        key: 'localVaultWriteFailed',
        values: { folderName: 'Main' }
      }
    };
    processClipPayloadMock.mockRejectedValue(localVaultError);
    getOptionsMock.mockResolvedValue({
      rest: { vault: 'FallbackVault' }
    });

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), 52, dependencies);

    await vi.waitFor(() => expect(notifyFailureMock).toHaveBeenCalled());
    expect(notifyFailureMock).toHaveBeenCalledWith(localVaultError);
    expect(sendMessageMock).toHaveBeenCalledWith(
      52,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'failure',
        error: expect.objectContaining({
          code: 'CLIP_RESULT_UNKNOWN',
          userMessageDescriptor: {
            key: 'saveResultUnknown'
          }
        })
      })
    );
  });

  it('passes local-folder fallback details to the success notification', async () => {
    processClipPayloadMock.mockResolvedValue({
      filePath: 'Articles/foo.md',
      vaultName: 'Secondary Vault',
      restVault: 'Secondary',
      destination: 'vault',
      storageTarget: 'rest-api',
      localFolderName: 'LocalVault',
      fallbackReason: 'folder-missing',
      classification: {
        status: 'success' as const,
        fallbackReason: undefined,
        errorDetail: undefined,
        topics: [],
        tags: []
      }
    });

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), undefined, dependencies);

    expect(notifySuccessMock).toHaveBeenCalledWith('Articles/foo.md', {
      vaultName: 'Secondary Vault',
      storageTarget: 'rest-api',
      localFolderName: 'LocalVault',
      fallbackReason: 'folder-missing'
    });
  });

  it('normalizes meta url and domain before processing incomplete payloads', async () => {
    processClipPayloadMock.mockResolvedValue({
      filePath: 'Articles/foo.md',
      vaultName: 'Secondary Vault',
      restVault: 'Secondary',
      destination: 'vault',
      storageTarget: 'rest-api',
      classification: {
        status: 'success' as const,
        fallbackReason: undefined,
        errorDetail: undefined,
        topics: [],
        tags: []
      }
    });

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(
      createMessage({
        meta: {
          url: '',
          resolvedUrl: 'https://resolved.example.com/path',
          sourceUrl: 'https://source.example.com/path',
          domain: ''
        }
      }),
      undefined,
      dependencies
    );

    const processCalls = processClipPayloadMock.mock.calls as Array<[ClipResultMessage['payload']]>;
    const processedPayload = processCalls[0]?.[0];
    expect(processedPayload?.meta?.url).toBe('https://resolved.example.com/path');
    expect(processedPayload?.meta?.domain).toBe('resolved.example.com');
  });

  it('injects a background operation id before handing payloads to the processor', async () => {
    processClipPayloadMock.mockResolvedValue({
      filePath: 'Articles/foo.md',
      vaultName: 'Secondary Vault',
      restVault: 'Secondary',
      destination: 'vault',
      storageTarget: 'rest-api',
      classification: {
        status: 'success' as const,
        fallbackReason: undefined,
        errorDetail: undefined,
        topics: [],
        tags: []
      }
    });

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(
      createMessage({
        meta: {
          url: 'https://example.com/articles/operation-id-test'
        }
      }),
      undefined,
      dependencies
    );

    const processCalls = processClipPayloadMock.mock.calls as Array<[ClipResultMessage['payload']]>;
    const processedPayload = processCalls[0]?.[0];
    expect(processedPayload?.meta?.operationId).toMatch(/^op_[a-z0-9]{6,24}$/);
  });

  it('swallows notification dispatch failures without breaking successful processing', async () => {
    processClipPayloadMock.mockResolvedValue({
      filePath: 'Articles/foo.md',
      vaultName: 'Secondary Vault',
      restVault: 'Secondary',
      destination: 'vault',
      storageTarget: 'rest-api',
      classification: {
        status: 'success' as const,
        fallbackReason: undefined,
        errorDetail: undefined,
        topics: [],
        tags: []
      }
    });
    notifySuccessMock.mockRejectedValueOnce(new Error('notifications unavailable'));

    const { handleClipResult, dependencies } = await loadPipeline();
    await expect(handleClipResult(createMessage(), 99, dependencies)).resolves.toMatchObject({
      success: true
    });

    expect(processClipPayloadMock).toHaveBeenCalled();
    expect(sendMessageMock).toHaveBeenCalledWith(
      99,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'success'
      })
    );
  });

  it('requests current-page local vault permission when processing asks for reauthorization', async () => {
    sendMessageMock.mockImplementation(async (_tabId, message) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === SHOW_LOCAL_VAULT_PERMISSION_PROMPT
      ) {
        return { action: 'granted', permissionState: 'granted' };
      }
      return undefined;
    });
    processClipPayloadMock.mockImplementation(
      async (_payload, hooks: ClipProcessingHooksWithPermission) => {
        const reauthResult = await hooks.requestLocalVaultPermission({
          folderId: 'folder-main',
          folderName: 'Blog',
          vaultName: 'blog'
        });
        expect(reauthResult).toEqual({ action: 'granted', permissionState: 'granted' });
        return {
          filePath: 'Articles/foo.md',
          vaultName: 'blog',
          restVault: 'blog',
          destination: 'vault',
          storageTarget: 'local-folder',
          localFolderName: 'Blog',
          classification: {
            status: 'success' as const,
            fallbackReason: undefined,
            errorDetail: undefined,
            topics: [],
            tags: []
          }
        };
      }
    );

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), 23, dependencies);

    expect(sendMessageMock).toHaveBeenCalledWith(
      23,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'progress',
        progress: {
          value: 60,
          message: {
            key: 'supportProgressLocalVaultPermissionRequest',
            values: { folderName: 'Blog' },
            fallback: 'Requesting local folder access: Blog'
          },
          variant: 'progress'
        }
      })
    );
    expect(sendMessageMock).toHaveBeenCalledWith(
      23,
      expect.objectContaining({
        type: SHOW_LOCAL_VAULT_PERMISSION_PROMPT,
        folderId: 'folder-main',
        folderName: 'Blog',
        vaultName: 'blog'
      })
    );
    expect(suppressPromptMock).not.toHaveBeenCalled();
    expect(notifySuccessMock).toHaveBeenCalledWith(
      'Articles/foo.md',
      expect.objectContaining({ storageTarget: 'local-folder', localFolderName: 'Blog' })
    );
  });

  it('persists the user choice to stop asking for a local vault permission prompt', async () => {
    sendMessageMock.mockImplementation(async (_tabId, message) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === SHOW_LOCAL_VAULT_PERMISSION_PROMPT
      ) {
        return { action: 'use-rest', persistRest: true, permissionState: 'denied' };
      }
      return undefined;
    });
    processClipPayloadMock.mockImplementation(
      async (_payload, hooks: ClipProcessingHooksWithPermission) => {
        const reauthResult = await hooks.requestLocalVaultPermission({
          folderId: 'folder-main',
          folderName: 'Blog',
          vaultName: 'blog'
        });
        expect(reauthResult).toEqual({
          action: 'use-rest',
          persistRest: true,
          permissionState: 'denied'
        });
        return {
          filePath: 'Articles/foo.md',
          vaultName: 'blog',
          restVault: 'blog',
          destination: 'vault',
          storageTarget: 'rest-api',
          localFolderName: 'Blog',
          fallbackReason: 'permission-denied',
          classification: {
            status: 'success' as const,
            fallbackReason: undefined,
            errorDetail: undefined,
            topics: [],
            tags: []
          }
        };
      }
    );

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), 23, dependencies);

    expect(suppressPromptMock).toHaveBeenCalledWith('folder-main');
  });

  it('does not ask again when a local vault permission prompt is suppressed for the folder', async () => {
    isPromptSuppressedMock.mockResolvedValue(true);
    processClipPayloadMock.mockImplementation(
      async (_payload, hooks: ClipProcessingHooksWithPermission) => {
        const reauthResult = await hooks.requestLocalVaultPermission({
          folderId: 'folder-main',
          folderName: 'Blog',
          vaultName: 'blog'
        });
        expect(reauthResult).toEqual({ action: 'use-rest', persistRest: true });
        return {
          filePath: 'Articles/foo.md',
          vaultName: 'blog',
          restVault: 'blog',
          destination: 'vault',
          storageTarget: 'rest-api',
          localFolderName: 'Blog',
          fallbackReason: 'permission-denied',
          classification: {
            status: 'success' as const,
            fallbackReason: undefined,
            errorDetail: undefined,
            topics: [],
            tags: []
          }
        };
      }
    );

    const { handleClipResult, dependencies } = await loadPipeline();
    await handleClipResult(createMessage(), 23, dependencies);

    expect(sendMessageMock).not.toHaveBeenCalledWith(
      23,
      expect.objectContaining({ type: SHOW_LOCAL_VAULT_PERMISSION_PROMPT })
    );
  });

  it('suppresses benign support-prompt send failures', async () => {
    processClipPayloadMock.mockResolvedValue({
      filePath: 'Articles/foo.md',
      vaultName: 'Secondary Vault',
      restVault: 'Secondary',
      destination: 'vault',
      storageTarget: 'rest-api',
      classification: {
        status: 'success' as const,
        fallbackReason: undefined,
        errorDetail: undefined,
        topics: [],
        tags: []
      }
    });
    sendMessageMock.mockRejectedValueOnce(new Error('Receiving end does not exist.'));

    const { handleClipResult, dependencies } = await loadPipeline();
    await expect(handleClipResult(createMessage(), 5, dependencies)).resolves.toMatchObject({
      success: true
    });

    expect(notifySuccessMock).toHaveBeenCalledWith('Articles/foo.md', {
      vaultName: 'Secondary Vault',
      storageTarget: 'rest-api',
      localFolderName: undefined,
      fallbackReason: undefined
    });
    expect(sendMessageMock).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        type: SHOW_SUPPORT_PROMPT,
        status: 'success'
      })
    );
  });
  it.each<TabsBoundaryErrorCode>(['NO_RECEIVER', 'TAB_NOT_FOUND'])(
    'ignores the normalized optional prompt outcome %s',
    async (code) => {
      const [{ TabsBoundaryError }, { errorHandler }, { dispatchSupportPrompt }] =
        await Promise.all([
          import('../../../src/platform/interfaces/tabs'),
          import('@shared/errors'),
          import('../../../src/background/pipelines/clipPipelineSupport')
        ]);
      const handle = vi.spyOn(errorHandler, 'handle').mockResolvedValue();
      try {
        const delivery = Promise.reject(new TabsBoundaryError(code));
        dispatchSupportPrompt({ sendSupportPrompt: () => delivery }, 5, { status: 'success' });
        await delivery.catch(() => undefined);
        expect(handle).not.toHaveBeenCalled();
      } finally {
        handle.mockRestore();
      }
    }
  );

  it('continues to report unexpected optional prompt transport failures', async () => {
    const [{ errorHandler }, { dispatchSupportPrompt }] = await Promise.all([
      import('@shared/errors'),
      import('../../../src/background/pipelines/clipPipelineSupport')
    ]);
    const handle = vi.spyOn(errorHandler, 'handle').mockResolvedValue();
    try {
      const failure = new Error('unexpected transport failure');
      const delivery = Promise.reject(failure);
      dispatchSupportPrompt({ sendSupportPrompt: () => delivery }, 5, { status: 'success' });
      await delivery.catch(() => undefined);
      await vi.waitFor(() => expect(handle).toHaveBeenCalledOnce());
      expect(handle.mock.calls[0]?.[0]).toMatchObject({
        code: 'CHROME_API_RUNTIME_ERROR',
        cause: failure
      });
      expect(handle.mock.calls[0]?.[1]).toEqual({ suppressNotifications: true });
    } finally {
      handle.mockRestore();
    }
  });
});
