import { DEFAULT_OPTIONS } from '../../../src/shared/config/defaultOptions';
import { describe, expect, it, vi } from 'vitest';
import { handleOptionsMutationMessage } from '../../../src/background/listeners/optionsMutationMessages';
import { OptionsMutationCoordinator } from '../../../src/background/services/optionsMutationCoordinator';
import type {
  PlainStructuredObject,
  PlainStructuredValue
} from '../../../src/shared/config/losslessObjectBoundaryTypes';
import {
  DeviceLocalVaultRecoveryError,
  type OptionsRawStorageRepository
} from '../../../src/shared/config/deviceLocalVaultRecoveryTransaction';
import {
  createOptionsMutationRequest,
  createOptionsMutationFailureResponse,
  type OptionsMutationResponse,
  OptionsMutationError,
  type OptionsMutationErrorCode
} from '../../../src/shared/types/optionsMutationMessages';

class RawOptionsRepository implements OptionsRawStorageRepository {
  readRaw(): Promise<PlainStructuredValue | null> {
    return Promise.resolve({});
  }

  writeRaw(_value: PlainStructuredObject): Promise<void> {
    return Promise.resolve();
  }
}

const request = createOptionsMutationRequest('typed-error-request', { kind: 'migrate' });

function createCoordinator(): OptionsMutationCoordinator {
  return new OptionsMutationCoordinator(new RawOptionsRepository());
}

function failureResponse(errorCode: OptionsMutationErrorCode): OptionsMutationResponse {
  return createOptionsMutationFailureResponse(request.requestId, errorCode);
}

describe('handleOptionsMutationMessage', () => {
  it('looks up a committed patch only for its issuing document and active worker', async () => {
    const coordinator = createCoordinator();
    const sender = { id: 'extension', documentId: 'document', tabId: 7, frameId: 0 };
    const patch = createOptionsMutationRequest('lookup', {
      kind: 'patch',
      patches: [{ path: ['interfaceTheme'], value: 'dark' }]
    });
    const lookup = { ...patch, command: { kind: 'patchReceipt' } };
    const execute = vi.spyOn(coordinator, 'execute').mockResolvedValue({
      snapshot: DEFAULT_OPTIONS,
      operationId: 'confirmed',
      rawSignature: 'sync',
      didWrite: true
    });
    await expect(handleOptionsMutationMessage(coordinator, patch, sender)).resolves.toMatchObject({
      success: true
    });
    await expect(handleOptionsMutationMessage(coordinator, lookup, sender)).resolves.toEqual({
      type: 'ZENDIO_OPTIONS_PATCH_RECEIPT',
      requestId: 'lookup',
      committed: true
    });
    for (const other of [{ ...sender, tabId: 8 }, { ...sender, documentId: 'reopened' }, {}]) {
      await expect(handleOptionsMutationMessage(coordinator, lookup, other)).resolves.toMatchObject(
        { committed: false }
      );
    }
    await expect(
      handleOptionsMutationMessage(createCoordinator(), lookup, sender)
    ).resolves.toMatchObject({ committed: false });
    await expect(
      handleOptionsMutationMessage(
        coordinator,
        { ...lookup, command: { kind: 'patchReceipt', patches: [] } },
        sender
      )
    ).resolves.toMatchObject({ errorCode: 'INVALID_OPTIONS_MUTATION' });
    expect(execute).toHaveBeenCalledOnce();
    execute.mockRejectedValueOnce(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));
    await expect(handleOptionsMutationMessage(coordinator, patch, sender)).resolves.toMatchObject({
      success: false
    });
    await expect(handleOptionsMutationMessage(coordinator, lookup, sender)).resolves.toMatchObject({
      committed: false
    });
    const retained = { ...lookup, requestId: 'retained' };
    await handleOptionsMutationMessage(coordinator, { ...patch, requestId: 'retained' }, sender);
    await expect(
      handleOptionsMutationMessage(coordinator, retained, sender)
    ).resolves.toMatchObject({ committed: true });
    for (let i = 0; i < 128; i++)
      await handleOptionsMutationMessage(
        coordinator,
        { ...patch, requestId: 'later-' + i },
        sender
      );
    await expect(
      handleOptionsMutationMessage(coordinator, retained, sender)
    ).resolves.toMatchObject({
      committed: false
    });
  });

  it('never confirms a replacement from a patch, another document, or a reused ID', async () => {
    const coordinator = createCoordinator();
    const sender = { id: 'extension', documentId: 'options', tabId: 3, frameId: 0 };
    const replace = createOptionsMutationRequest('import-id', {
      kind: 'replace',
      replacement: { interfaceTheme: 'dark' }
    });
    const execute = vi.spyOn(coordinator, 'execute').mockResolvedValue({
      snapshot: DEFAULT_OPTIONS,
      operationId: 'import',
      rawSignature: 'raw',
      didWrite: true
    });
    const receipt = { ...replace, command: { kind: 'replaceReceipt' } };
    const read = (kind: string, source = sender) =>
      handleOptionsMutationMessage(coordinator, { ...receipt, command: { kind } }, source);
    await handleOptionsMutationMessage(coordinator, replace, sender);
    expect(await read('replaceReceipt')).toEqual({
      type: 'ZENDIO_OPTIONS_REPLACE_RECEIPT',
      requestId: 'import-id',
      committed: true
    });
    expect(await read('patchReceipt')).toMatchObject({ committed: false });
    expect(await read('replaceReceipt', { ...sender, documentId: 'other' })).toMatchObject({
      committed: false
    });
    expect(
      await handleOptionsMutationMessage(
        coordinator,
        { ...receipt, command: { kind: 'replaceReceipt', replacement: {} } },
        sender
      )
    ).toMatchObject({ errorCode: 'INVALID_OPTIONS_MUTATION' });
    expect(execute).toHaveBeenCalledOnce();
    await handleOptionsMutationMessage(coordinator, replace, sender);
    expect(await read('replaceReceipt')).toMatchObject({ committed: false });
    const patch = createOptionsMutationRequest('patch-id', {
      kind: 'patch',
      patches: [{ path: ['interfaceTheme'], value: 'light' }]
    });
    await handleOptionsMutationMessage(coordinator, patch, sender);
    expect(
      await handleOptionsMutationMessage(coordinator, { ...receipt, requestId: 'patch-id' }, sender)
    ).toMatchObject({ committed: false });
  });

  it('accepts valid reviewed-value conditions and rejects malformed conditions before dispatch', async () => {
    const coordinator = createCoordinator();
    const execute = vi
      .spyOn(coordinator, 'execute')
      .mockRejectedValue(new OptionsMutationError('EXTERNAL_SYNC_CONFLICT'));
    const guarded = createOptionsMutationRequest('guarded', {
      kind: 'patch',
      patches: [{ path: ['interfaceTheme'], value: 'dark' }],
      expected: [{ path: ['interfaceTheme'], value: 'light' }]
    });
    expect(await handleOptionsMutationMessage(coordinator, guarded)).toMatchObject({
      success: false,
      errorCode: 'EXTERNAL_SYNC_CONFLICT'
    });
    expect(execute).toHaveBeenCalledWith(guarded.command);
    execute.mockClear();
    const invalid = {
      ...guarded,
      command: { ...guarded.command, expected: [{ path: ['not-a-setting'], value: true }] }
    };
    expect(await handleOptionsMutationMessage(coordinator, invalid)).toMatchObject({
      success: false,
      errorCode: 'INVALID_OPTIONS_MUTATION'
    });
    expect(execute).not.toHaveBeenCalled();
  });
  it('preserves an external sync conflict from Local Vault recovery', async () => {
    const coordinator = createCoordinator();
    vi.spyOn(coordinator, 'execute').mockRejectedValueOnce(
      new DeviceLocalVaultRecoveryError('EXTERNAL_SYNC_CONFLICT')
    );

    await expect(handleOptionsMutationMessage(coordinator, request)).resolves.toEqual(
      failureResponse('EXTERNAL_SYNC_CONFLICT')
    );
  });

  it('preserves a storage failure from Local Vault recovery', async () => {
    const coordinator = createCoordinator();
    vi.spyOn(coordinator, 'execute').mockRejectedValueOnce(
      new DeviceLocalVaultRecoveryError('OPTIONS_STORAGE_FAILURE')
    );

    await expect(handleOptionsMutationMessage(coordinator, request)).resolves.toEqual(
      failureResponse('OPTIONS_STORAGE_FAILURE')
    );
  });

  it('maps an untyped execution error to a storage failure', async () => {
    const coordinator = createCoordinator();
    vi.spyOn(coordinator, 'execute').mockRejectedValueOnce(new Error('untyped failure'));

    await expect(handleOptionsMutationMessage(coordinator, request)).resolves.toEqual(
      failureResponse('OPTIONS_STORAGE_FAILURE')
    );
  });

  it('returns authority unavailable without executing a coordinator', async () => {
    const coordinator = createCoordinator();
    const execute = vi.spyOn(coordinator, 'execute');

    await expect(handleOptionsMutationMessage(undefined, request)).resolves.toEqual(
      failureResponse('OPTIONS_MUTATION_AUTHORITY_UNAVAILABLE')
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it('preserves an existing non-storage Options mutation error', async () => {
    const coordinator = createCoordinator();
    vi.spyOn(coordinator, 'execute').mockRejectedValueOnce(
      new OptionsMutationError('OPTIONS_QUOTA_EXCEEDED')
    );

    await expect(handleOptionsMutationMessage(coordinator, request)).resolves.toEqual(
      failureResponse('OPTIONS_QUOTA_EXCEEDED')
    );
  });
});

describe('routing recovery request validation', () => {
  it('rejects malformed recovery snapshots before any replacement reaches the coordinator', async () => {
    const coordinator = createCoordinator();
    const execute = vi.spyOn(coordinator, 'execute');
    for (const recoverySnapshot of ['', 'a'.repeat(63), 'b'.repeat(65), 'Z'.repeat(64)]) {
      const request = createOptionsMutationRequest('restore-test', {
        kind: 'replace',
        replacement: {},
        recoverySnapshot
      });
      await expect(handleOptionsMutationMessage(coordinator, request)).resolves.toMatchObject({
        success: false,
        errorCode: 'INVALID_OPTIONS_MUTATION'
      });
    }
    expect(execute).not.toHaveBeenCalled();
    await expect(
      coordinator.execute({ kind: 'replace', replacement: {}, recoverySnapshot: 'a'.repeat(64) })
    ).rejects.toMatchObject({ code: 'OPTIONS_REPLACEMENT_REJECTED' });
  });
});

it.each(['trim', 'trimCopy', 'keep', 'unknown'])(
  'rejects retired routing action %s without reaching the writer',
  async (action) => {
    const owner = createCoordinator();
    const spy = vi.spyOn(owner, 'resolveRouting');
    const result = await handleOptionsMutationMessage(
      owner,
      {
        type: 'ZENDIO_OPTIONS_MUTATION',
        requestId: 'old',
        command: {
          kind: 'routingReview',
          key: 'zendio.damagedRoutingSnapshot.v1',
          expected: 'a'.repeat(64),
          action
        }
      },
      { url: 'chrome-extension://test/options/index.html' },
      'chrome-extension://test/options/index.html'
    );
    expect(result).toMatchObject({ errorCode: 'INVALID_OPTIONS_MUTATION' });
    expect(spy).not.toHaveBeenCalled();
  }
);
