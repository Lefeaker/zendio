import {
  archiveRoutingCopy,
  readRoutingReview,
  RECOVERY_KEY,
  ROUTING_CONFLICT_KEY,
  type RoutingChoice
} from '@shared/config/routingCopies';
import { getTestRestUrls } from '../../fixtures/configTestHelpers';
import { IncompleteRoutingError, SyncedOptionsStorage } from '@shared/config/routingStorage';
import { legacyRoutingPages } from '../../utils/legacyRoutingPages';
import type { RoutingRule } from '@shared/types';
import { normalizeOptionsForTransfer } from '@options/utils/optionsTransfer';
import { describe, expect, it, vi } from 'vitest';
import type { StorageAreaService } from '../../../src/platform/interfaces/storage';
import {
  createBackgroundOptionsRepository,
  OptionsMutationCoordinator,
  type OptionsMutationCoordinatorOptions
} from '../../../src/background/services/optionsMutationCoordinator';
import { decodeStoredOptions } from '../../../src/shared/config/storedOptionsCodec';
import {
  captureDeviceLocalVaultBindings,
  optionsValuesEqual
} from '../../../src/shared/config/deviceLocalVaultBindings';
import { createMemoryStorageService } from '../../../src/platform/preview/memoryStorage';
import {
  DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY,
  DeviceLocalVaultCleanupJournal
} from '../../../src/shared/config/deviceLocalVaultCleanupJournal';
import {
  DeviceLocalVaultCleanupExecutor,
  DeviceLocalVaultLocalCommitter,
  DeviceLocalVaultRecoveryStorage
} from '../../../src/shared/config/deviceLocalVaultCleanupExecutor';
import type {
  DeviceLocalVaultBindingRepository,
  DeviceLocalPrivacyCommitter,
  OptionsRawStorageRepository
} from '../../../src/infrastructure/repositories/ChromeOptionsRepository';
import { ChromeOptionsRepository } from '../../../src/infrastructure/repositories/ChromeOptionsRepository';
import { createDeviceLocalPrivacyCommitter } from '../../../src/background/services/deviceLocalPrivacyCommitter';
import {
  DEVICE_LOCAL_PRIVACY_CONFIG_KEY,
  DEVICE_LOCAL_PRIVACY_CONSENT_KEY
} from '../../../src/shared/config/deviceLocalPrivacy';
import { DEVICE_LOCAL_VAULT_BINDINGS_KEY } from '../../../src/shared/config/deviceLocalVaultBindings';
import type { DeviceLocalVaultBindingSnapshot } from '../../../src/shared/config/deviceLocalVaultBindings';
import type {
  PlainStructuredObject,
  PlainStructuredValue
} from '../../../src/shared/config/losslessObjectBoundaryTypes';
import {
  portableOptionsIdentity,
  type DeviceLocalVaultRecoveryObservation
} from '../../../src/shared/config/deviceLocalVaultRecoveryTransaction';
import type { CompleteOptions, PrivacyPreferencesOptions } from '../../../src/shared/types/options';
import {
  OptionsMutationError,
  type OptionsPatch
} from '../../../src/shared/types/optionsMutationMessages';

const expectedTargetDigest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);

const privacy0: PrivacyPreferencesOptions = {
  analytics: false,
  errorReporting: false,
  debugMode: false
};

function requirePlainStructuredObject(value: PlainStructuredValue | null): PlainStructuredObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('EXPECTED_PLAIN_STRUCTURED_OBJECT');
  return value;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function authorizedFolder(
  raw: PlainStructuredObject,
  localFolderId: string,
  localFolderName: string
) {
  const runtime = decodeStoredOptions(raw).runtime;
  const vault = runtime.vaultRouter?.vaults[0];
  if (!vault) throw new Error('missing test vault');
  Object.assign(vault, { localFolderId, localFolderName });
  return captureDeviceLocalVaultBindings(runtime, 'vaultRouter');
}
class RawRepository implements OptionsRawStorageRepository {
  writes: PlainStructuredObject[] = [];
  failNextWrite = false;

  constructor(public raw: PlainStructuredValue | null) {}

  readRaw(): Promise<PlainStructuredValue | null> {
    return Promise.resolve(clone(this.raw));
  }

  writeRaw(value: PlainStructuredObject): Promise<void> {
    if (this.failNextWrite) {
      this.failNextWrite = false;
      return Promise.reject(new Error('write failed'));
    }
    this.raw = clone(value);
    this.writes.push(clone(value));
    return Promise.resolve();
  }
}

class VaultRawRepository extends RawRepository implements DeviceLocalVaultBindingRepository {
  bindings: DeviceLocalVaultBindingSnapshot = { version: 1, bindings: {} };
  failNextBindingWrite = false;

  readVaultBindings(): Promise<DeviceLocalVaultBindingSnapshot> {
    return Promise.resolve(clone(this.bindings));
  }

  writeVaultBindings(snapshot: DeviceLocalVaultBindingSnapshot): Promise<void> {
    if (this.failNextBindingWrite) {
      this.failNextBindingWrite = false;
      return Promise.reject(new Error('binding write failed'));
    }
    this.bindings = clone(snapshot);
    return Promise.resolve();
  }
}

function createCoordinator(
  repository: OptionsRawStorageRepository,
  options: OptionsMutationCoordinatorOptions = {}
): OptionsMutationCoordinator {
  return new OptionsMutationCoordinator(repository, {
    createOperationId: () => 'operation-id',
    yieldAfterWrite: () => Promise.resolve(),
    ...options
  });
}

function createVaultJournal(
  storage: ReturnType<typeof createMemoryStorageService>,
  repository: VaultRawRepository,
  removeDirectory: (folderId: string) => Promise<void> = () => Promise.resolve()
): DeviceLocalVaultCleanupJournal {
  const observe = async (
    transaction: Parameters<NonNullable<DeviceLocalPrivacyCommitter['observe']>>[0],
    direction: 'forward' | 'restore'
  ): Promise<DeviceLocalVaultRecoveryObservation> => {
    const raw = requirePlainStructuredObject(repository.raw);
    const identity = await portableOptionsIdentity(raw);
    const request = {
      preimageIdentity: transaction.portable.preimageIdentity,
      proposedIdentity: transaction.portable.proposedIdentity,
      privacyRestoreTarget: transaction.privacy.restoreTarget,
      privacyForwardTarget: transaction.privacy.forwardTarget
    };
    const primaryIdentity =
      direction === 'forward' ? request.proposedIdentity : request.preimageIdentity;
    const secondaryIdentity =
      direction === 'forward' ? request.preimageIdentity : request.proposedIdentity;
    const portableState: DeviceLocalVaultRecoveryObservation['portableState'] =
      identity === primaryIdentity
        ? direction === 'forward'
          ? 'proposal'
          : 'preimage'
        : identity === secondaryIdentity
          ? direction === 'forward'
            ? 'preimage'
            : 'proposal'
          : 'third';
    const primary =
      direction === 'forward' ? request.privacyForwardTarget : request.privacyRestoreTarget;
    const secondary =
      direction === 'forward' ? request.privacyRestoreTarget : request.privacyForwardTarget;
    const privacyState: DeviceLocalVaultRecoveryObservation['privacyState'] = optionsValuesEqual(
      privacy0,
      primary
    )
      ? direction
      : optionsValuesEqual(privacy0, secondary)
        ? direction === 'forward'
          ? 'restore'
          : 'forward'
        : 'third';
    return { portableState, privacyState, portableRaw: clone(raw), privacy: clone(privacy0) };
  };
  const recoveryStorage = new DeviceLocalVaultRecoveryStorage(
    storage.local,
    () => repository.readVaultBindings(),
    (snapshot) => repository.writeVaultBindings(snapshot),
    async () => {
      const raw = await repository.readRaw();
      return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {};
    }
  );
  return new DeviceLocalVaultCleanupJournal(
    recoveryStorage,
    new DeviceLocalVaultCleanupExecutor(recoveryStorage, removeDirectory),
    new DeviceLocalVaultLocalCommitter(recoveryStorage),
    {
      observe,
      compensate: async (transaction) => {
        const current = await observe(transaction, 'restore');
        if (current.portableState === 'proposal')
          repository.raw = clone(transaction.portable.preimage);
        return observe(transaction, 'restore');
      }
    }
  );
}

function createConcreteVaultJournal(
  storage: ReturnType<typeof createMemoryStorageService>,
  repository: ChromeOptionsRepository,
  committer: DeviceLocalPrivacyCommitter,
  removeDirectory: (folderId: string) => Promise<void>
) {
  const observe = committer.observe?.bind(committer);
  const compensate = committer.compensate?.bind(committer);
  if (!observe || !compensate) throw new Error('recovery operations unavailable');
  const recoveryStorage = new DeviceLocalVaultRecoveryStorage(
    storage.local,
    () => repository.readVaultBindings(),
    (snapshot) => repository.writeVaultBindings(snapshot),
    async () => requirePlainStructuredObject(await repository.readRaw())
  );
  return new DeviceLocalVaultCleanupJournal(
    recoveryStorage,
    new DeviceLocalVaultCleanupExecutor(recoveryStorage, removeDirectory),
    new DeviceLocalVaultLocalCommitter(recoveryStorage),
    { observe, compensate }
  );
}

function commitPortable(repository: VaultRawRepository): DeviceLocalPrivacyCommitter['execute'] {
  return async (command, applyCommand, _quotaBytesPerItem, lifecycle) => {
    const raw = repository.raw;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new OptionsMutationError('OPTIONS_MUTATION_REJECTED');
    }
    const mutation = applyCommand(raw, command);
    const writeRequired = !optionsValuesEqual(raw, mutation.next);
    await lifecycle?.beforePortableDecision({
      portablePreimage: raw,
      portableProposal: mutation.next,
      writeRequired,
      verification: mutation.verification,
      privacyRestoreTarget: privacy0,
      privacyForwardTarget: privacy0,
      privacyWriteRequired: false
    });
    await lifecycle?.beforeForwardMutation();
    if (writeRequired) repository.raw = clone(mutation.next);
    return { raw: mutation.next, didWrite: writeRequired };
  };
}

describe('OptionsMutationCoordinator', () => {
  it('checks reviewed values inside the writer queue and rejects the whole stale batch before writing', async () => {
    const repository = new RawRepository({ readingSession: { exportMode: 'highlights' } });
    const coordinator = createCoordinator(repository);
    await coordinator.initialize();
    const first = coordinator.patch([{ path: ['readingSession', 'exportMode'], value: 'full' }]);
    const stale = coordinator.patch(
      [
        { path: ['readingSession', 'exportMode'], value: 'highlights' },
        { path: ['interfaceTheme'], value: 'dark' }
      ],
      [{ path: ['readingSession', 'exportMode'], value: 'highlights' }]
    );
    await first;
    const count = repository.writes.length;
    await expect(stale).rejects.toEqual(new OptionsMutationError('EXTERNAL_SYNC_CONFLICT'));
    expect(repository.writes).toHaveLength(count);
    expect(decodeStoredOptions(repository.raw).runtime.readingSession.exportMode).toBe('full');
    expect(decodeStoredOptions(repository.raw).runtime.interfaceTheme).toBe('system');
  });

  it('keeps unrelated concurrent edits while applying a reviewed field against composed defaults', async () => {
    const repository = new RawRepository({});
    const coordinator = createCoordinator(repository);
    await coordinator.patch([{ path: ['templates', 'article'], value: 'Unrelated/{title}.md' }]);
    const result = await coordinator.patch(
      [{ path: ['readingSession', 'exportMode'], value: 'full' }],
      [{ path: ['readingSession', 'exportMode'], value: 'highlights' }]
    );
    expect(result.snapshot.templates.article).toBe('Unrelated/{title}.md');
    expect(result.snapshot.readingSession.exportMode).toBe('full');
  });
  it('admits commands only after privacy recovery, vault recovery, and migration', async () => {
    const events: string[] = [];
    const repository = new VaultRawRepository({ interfaceTheme: 'system' });
    const execute: DeviceLocalPrivacyCommitter['execute'] = (command, applyCommand) =>
      new Promise((resolve) => {
        events.push(command.kind);
        const raw = requirePlainStructuredObject(repository.raw);
        const mutation = applyCommand(raw, command);
        repository.raw = clone(mutation.next);
        resolve({ raw: mutation.next, didWrite: command.kind !== 'migrate' });
      });
    const journal = createVaultJournal(createMemoryStorageService(), repository);
    vi.spyOn(journal, 'recover').mockImplementation(
      () =>
        new Promise((resolve) => {
          events.push('vault-recovery');
          resolve(null);
        })
    );
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: {
        recover: () =>
          new Promise<void>((resolve) => {
            events.push('privacy-recovery');
            resolve();
          }),
        execute
      },
      deviceLocalVaultCleanupJournal: journal
    });

    await coordinator.patch([{ path: ['interfaceTheme'], value: 'dark' }]);

    expect(events).toEqual([
      'privacy-recovery',
      'vault-recovery',
      'migrate',
      'vault-recovery',
      'patch'
    ]);
  });

  it('does not recapture the composed REST binding during an explicit vaultRouter clear', () => {
    const runtime = decodeStoredOptions({}).runtime;
    runtime.rest.localFolderId = 'folder-old';
    runtime.rest.localFolderName = 'Old Folder';
    runtime.vaultRouter = {
      defaultVaultId: 'primary',
      vaults: [
        {
          id: 'primary',
          name: 'Primary',
          vault: 'Primary',
          httpsUrl: '',
          httpUrl: '',
          apiKey: ''
        }
      ]
    };

    expect(captureDeviceLocalVaultBindings(runtime, 'vaultRouter')).toEqual({
      version: 1,
      bindings: {}
    });
  });

  it('stores selected vault bindings locally while the privacy owner scrubs synchronized bytes', async () => {
    let portable: PlainStructuredObject = {
      privacyPreferences: { analytics: false, errorReporting: false, debugMode: false },
      opaqueRoot: { keep: true }
    };
    const repository = new VaultRawRepository(portable);
    const privacy = { analytics: false, errorReporting: false, debugMode: false };
    const execute: DeviceLocalPrivacyCommitter['execute'] = (command, applyCommand) => {
      const mutation = applyCommand({ ...portable, privacyPreferences: privacy }, command);
      portable = { ...mutation.next };
      delete portable.privacyPreferences;
      repository.raw = clone(portable);
      return Promise.resolve({ raw: portable, privacy, didWrite: true });
    };
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute }
    });

    const result = await coordinator.patch([
      {
        path: ['vaultRouter'],
        value: {
          defaultVaultId: 'primary',
          vaults: [
            {
              id: 'primary',
              name: 'Primary',
              vault: 'Primary',
              httpsUrl: '',
              httpUrl: '',
              apiKey: '',
              localFolderId: 'folder-primary',
              localFolderName: 'Primary Folder'
            }
          ]
        }
      }
    ]);

    expect(repository.raw).toEqual({
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      },
      opaqueRoot: { keep: true }
    });
    expect(repository.bindings.bindings).toEqual({
      primary: {
        folderId: 'folder-primary',
        folderName: 'Primary Folder',
        targetDigest: expectedTargetDigest
      }
    });
    expect(result.snapshot.vaultRouter?.vaults[0]?.localFolderId).toBe('folder-primary');
    expect(result.snapshot.privacyPreferences).toEqual(privacy);
  });

  it('commits a local-only binding change through an exact no-write portable decision', async () => {
    const portable: PlainStructuredObject = {
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      }
    };
    const repository = new VaultRawRepository(portable);
    repository.bindings = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    const storage = createMemoryStorageService();
    const journal = createVaultJournal(storage, repository);
    const prepare = vi.spyOn(journal, 'prepare');
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>(commitPortable(repository));
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute },
      deviceLocalVaultCleanupJournal: journal
    });

    const result = await coordinator.patch([
      {
        path: ['vaultRouter'],
        value: {
          defaultVaultId: 'primary',
          vaults: [
            {
              id: 'primary',
              name: 'Primary',
              vault: 'Primary',
              httpsUrl: '',
              httpUrl: '',
              apiKey: '',
              localFolderId: 'folder-new',
              localFolderName: 'New Folder'
            }
          ]
        }
      }
    ]);

    expect(result.didWrite).toBe(true);
    expect(repository.raw).toEqual(portable);
    expect(repository.bindings.bindings.primary).toEqual({
      folderId: 'folder-new',
      folderName: 'New Folder',
      targetDigest: expectedTargetDigest
    });
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ writeRequired: false }));
  });

  it('keeps mixed privacy and vault state atomic when the binding write fails', async () => {
    const originalRaw: PlainStructuredObject = {
      privacyPreferences: { analytics: false, errorReporting: false, debugMode: false },
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      },
      opaqueRoot: { keep: true }
    };
    const repository = new VaultRawRepository(originalRaw);
    repository.bindings = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    let privacy = { analytics: false, errorReporting: false, debugMode: false };
    const storage = createMemoryStorageService();
    const journal = createVaultJournal(storage, repository);
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>(
      async (command, applyCommand, _quotaBytesPerItem, lifecycle) => {
        const mutation = applyCommand({ ...originalRaw, privacyPreferences: privacy }, command);
        privacy = clone(decodeStoredOptions(mutation.next).runtime.privacyPreferences);
        await lifecycle?.beforePortableDecision({
          portablePreimage: originalRaw,
          portableProposal: mutation.next,
          writeRequired: true,
          verification: mutation.verification,
          privacyRestoreTarget: privacy0,
          privacyForwardTarget: privacy,
          privacyWriteRequired: true
        });
        await lifecycle?.beforeForwardMutation();
        repository.raw = clone(mutation.next);
        return { raw: mutation.next, privacy, didWrite: true };
      }
    );
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute },
      deviceLocalVaultCleanupJournal: journal
    });
    await coordinator.initialize();
    execute.mockClear();
    repository.failNextBindingWrite = true;

    await expect(
      coordinator.patch([
        { path: ['privacyPreferences', 'analytics'], value: true },
        {
          path: ['vaultRouter'],
          value: {
            defaultVaultId: 'primary',
            vaults: [
              {
                id: 'primary',
                name: 'Primary',
                vault: 'Primary',
                httpsUrl: '',
                httpUrl: '',
                apiKey: '',
                localFolderId: 'folder-new',
                localFolderName: 'New Folder'
              }
            ]
          }
        }
      ])
    ).rejects.toEqual(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));

    expect(execute).toHaveBeenCalledOnce();
    expect(repository.raw).toEqual(originalRaw);
    expect(repository.bindings).toEqual({
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    });
    await expect(
      storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)
    ).resolves.toBeUndefined();
  });

  it('attempts B1 before any real portable or privacy forward write', async () => {
    const portablePreimage = {
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      }
    } satisfies PlainStructuredObject;
    const previousBindings: DeviceLocalVaultBindingSnapshot = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    const storage = createMemoryStorageService();
    await storage.sync.set('options', portablePreimage);
    await storage.local.set(DEVICE_LOCAL_PRIVACY_CONSENT_KEY, {
      analytics: false,
      errorReporting: false,
      timestamp: 1,
      version: '1.0'
    });
    await storage.local.set(DEVICE_LOCAL_PRIVACY_CONFIG_KEY, { debugMode: false });
    await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, previousBindings);
    const repository = new ChromeOptionsRepository(storage);
    const committer = createDeviceLocalPrivacyCommitter(storage, repository);
    const journal = createConcreteVaultJournal(storage, repository, committer, () =>
      Promise.resolve()
    );
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: committer,
      deviceLocalVaultCleanupJournal: journal
    });
    await coordinator.initialize();
    const forwardEvents: string[] = [];
    const originalSyncSet = storage.sync.set.bind(storage.sync);
    const originalLocalSet = storage.local.set.bind(storage.local);
    const originalSetMany = storage.local.setMany.bind(storage.local);
    let failedBinding = false;
    storage.sync.set = vi.fn<StorageAreaService['set']>(async (key, value) => {
      forwardEvents.push('portable');
      await originalSyncSet(key, value);
    });
    storage.local.setMany = vi.fn<StorageAreaService['setMany']>(async (entries) => {
      forwardEvents.push('privacy-forward');
      await originalSetMany(entries);
    });
    storage.local.set = vi.fn<StorageAreaService['set']>(async (key, value) => {
      if (key === DEVICE_LOCAL_VAULT_BINDINGS_KEY && !failedBinding) {
        failedBinding = true;
        forwardEvents.push('binding-stage');
        throw new Error('binding stage failed');
      }
      if (key === 'deviceLocalPrivacyTransaction') forwardEvents.push('privacy-begin');
      await originalLocalSet(key, value);
    });

    await expect(
      coordinator.patch([
        { path: ['privacyPreferences', 'analytics'], value: true },
        {
          path: ['vaultRouter'],
          value: {
            ...portablePreimage.vaultRouter,
            vaults: [
              {
                ...portablePreimage.vaultRouter.vaults[0],
                localFolderId: 'folder-new',
                localFolderName: 'New Folder'
              }
            ]
          }
        }
      ])
    ).rejects.toEqual(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));

    expect(forwardEvents).toEqual(['binding-stage']);
    await expect(repository.readRaw()).resolves.toEqual(portablePreimage);
    await expect(repository.readPrivacy()).resolves.toEqual(privacy0);
    await expect(repository.readVaultBindings()).resolves.toEqual(previousBindings);
  });

  it('compensates portable state when the real privacy commit fails after P1', async () => {
    const portablePreimage: PlainStructuredObject = {
      interfaceTheme: 'system',
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      }
    };
    const previousBindings: DeviceLocalVaultBindingSnapshot = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    const storage = createMemoryStorageService();
    await storage.sync.set('options', portablePreimage);
    await storage.local.set(DEVICE_LOCAL_PRIVACY_CONSENT_KEY, {
      analytics: false,
      errorReporting: false,
      timestamp: 1,
      version: '1.0'
    });
    await storage.local.set(DEVICE_LOCAL_PRIVACY_CONFIG_KEY, { debugMode: false });
    await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, previousBindings);
    const repository = new ChromeOptionsRepository(storage);
    const committer = createDeviceLocalPrivacyCommitter(storage, repository);
    const removeDirectory = vi.fn(() => Promise.resolve());
    const journal = createConcreteVaultJournal(storage, repository, committer, removeDirectory);
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: committer,
      deviceLocalVaultCleanupJournal: journal
    });
    await coordinator.initialize();
    const bindingWrite = vi.spyOn(repository, 'writeVaultBindings');
    const originalSetMany = storage.local.setMany.bind(storage.local);
    storage.local.setMany = vi
      .fn<typeof storage.local.setMany>()
      .mockRejectedValueOnce(new Error('privacy write failed'))
      .mockImplementation(originalSetMany);

    await expect(
      coordinator.patch([
        { path: ['interfaceTheme'], value: 'dark' },
        { path: ['privacyPreferences', 'analytics'], value: true },
        {
          path: ['vaultRouter'],
          value: {
            defaultVaultId: 'primary',
            vaults: [
              {
                id: 'primary',
                name: 'Primary',
                vault: 'Primary',
                httpsUrl: '',
                httpUrl: '',
                apiKey: '',
                localFolderId: 'folder-new',
                localFolderName: 'New Folder'
              }
            ]
          }
        }
      ])
    ).rejects.toEqual(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));

    await expect(repository.readRaw()).resolves.toEqual(portablePreimage);
    await expect(repository.readPrivacy()).resolves.toEqual(privacy0);
    await expect(repository.readVaultBindings()).resolves.toEqual(previousBindings);
    expect(bindingWrite.mock.calls).toEqual([[expect.any(Object)], [previousBindings]]);
    expect(bindingWrite.mock.calls[0]?.[0]).toMatchObject({
      bindings: { primary: { folderId: 'folder-new' } }
    });
    expect(removeDirectory).not.toHaveBeenCalled();
    await expect(
      storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)
    ).resolves.toBeUndefined();
  });

  it('reconstructs success when the real privacy write commits F before reporting failure', async () => {
    const portablePreimage: PlainStructuredObject = {
      interfaceTheme: 'system',
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      }
    };
    const previousBindings: DeviceLocalVaultBindingSnapshot = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    const storage = createMemoryStorageService();
    await storage.sync.set('options', portablePreimage);
    await storage.local.set(DEVICE_LOCAL_PRIVACY_CONSENT_KEY, {
      analytics: false,
      errorReporting: false,
      timestamp: 1,
      version: '1.0'
    });
    await storage.local.set(DEVICE_LOCAL_PRIVACY_CONFIG_KEY, { debugMode: false });
    await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, previousBindings);
    const repository = new ChromeOptionsRepository(storage);
    const committer = createDeviceLocalPrivacyCommitter(storage, repository);
    const removeDirectory = vi.fn(() => Promise.resolve());
    const journal = createConcreteVaultJournal(storage, repository, committer, removeDirectory);
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: committer,
      deviceLocalVaultCleanupJournal: journal
    });
    await coordinator.initialize();
    const bindingWrite = vi.spyOn(repository, 'writeVaultBindings');
    const originalSetMany = storage.local.setMany.bind(storage.local);
    storage.local.setMany = vi.fn<StorageAreaService['setMany']>(async (values) => {
      await originalSetMany(values);
      throw new Error('ambiguous privacy callback');
    });

    const result = await coordinator.patch([
      { path: ['interfaceTheme'], value: 'dark' },
      { path: ['privacyPreferences', 'analytics'], value: true },
      {
        path: ['vaultRouter'],
        value: {
          defaultVaultId: 'primary',
          vaults: [
            {
              id: 'primary',
              name: 'Primary',
              vault: 'Primary',
              httpsUrl: '',
              httpUrl: '',
              apiKey: '',
              localFolderId: 'folder-new',
              localFolderName: 'New Folder'
            }
          ]
        }
      }
    ]);

    await expect(repository.readRaw()).resolves.toMatchObject({ interfaceTheme: 'dark' });
    await expect(repository.readPrivacy()).resolves.toEqual({ ...privacy0, analytics: true });
    await expect(repository.readVaultBindings()).resolves.toEqual({
      version: 1,
      bindings: {
        primary: {
          folderId: 'folder-new',
          folderName: 'New Folder',
          targetDigest: expectedTargetDigest
        }
      }
    });
    expect(result.snapshot.privacyPreferences.analytics).toBe(true);
    expect(bindingWrite).toHaveBeenCalledOnce();
    expect(removeDirectory).toHaveBeenCalledWith('folder-old');
    await expect(
      storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)
    ).resolves.toBeUndefined();
  });

  it('restores the previous vault binding when the coordinated commit fails', async () => {
    const originalRaw: PlainStructuredObject = {
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      },
      opaqueRoot: { keep: true }
    };
    const repository = new VaultRawRepository(originalRaw);
    repository.bindings = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>(() =>
      Promise.reject(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'))
    );
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute }
    });

    await expect(
      coordinator.patch([
        {
          path: ['vaultRouter'],
          value: {
            defaultVaultId: 'primary',
            vaults: [
              {
                id: 'primary',
                name: 'Primary',
                vault: 'Primary',
                httpsUrl: '',
                httpUrl: '',
                apiKey: '',
                localFolderId: 'folder-new',
                localFolderName: 'New Folder'
              }
            ]
          }
        }
      ])
    ).rejects.toEqual(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));

    expect(execute).toHaveBeenCalledOnce();
    expect(repository.raw).toEqual(originalRaw);
    expect(repository.bindings).toEqual({
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    });
  });

  it('persists local commit before a bounded cleanup failure and recovers later', async () => {
    const originalRaw: PlainStructuredObject = {
      rest: {
        vault: 'Primary',
        httpsUrl: '',
        httpUrl: '',
        apiKey: ''
      },
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      },
      opaqueRoot: { keep: true }
    };
    const repository = new VaultRawRepository(originalRaw);
    const authorized = authorizedFolder(originalRaw, 'folder-old', 'Old Folder');
    repository.bindings = authorized;
    const storage = createMemoryStorageService();
    const removeDirectory = vi
      .fn<(folderId: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('indexeddb unavailable'))
      .mockResolvedValue(undefined);
    const journal = createVaultJournal(storage, repository, removeDirectory);
    const journalWrite = vi.spyOn(storage.local, 'set');
    const bindingWrite = vi.spyOn(repository, 'writeVaultBindings');
    const portableWrite = vi.fn();
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>(
      async (command, applyCommand, _quotaBytesPerItem, lifecycle) => {
        const mutation = applyCommand(requirePlainStructuredObject(repository.raw), command);
        await lifecycle?.beforePortableDecision({
          portablePreimage: requirePlainStructuredObject(repository.raw),
          portableProposal: mutation.next,
          writeRequired: true,
          verification: mutation.verification,
          privacyRestoreTarget: privacy0,
          privacyForwardTarget: privacy0,
          privacyWriteRequired: false
        });
        await lifecycle?.beforeForwardMutation();
        portableWrite();
        repository.raw = clone(mutation.next);
        return { raw: mutation.next, didWrite: true };
      }
    );
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute },
      deviceLocalVaultCleanupJournal: journal
    });
    await coordinator.initialize();
    execute.mockClear();
    portableWrite.mockClear();
    journalWrite.mockClear();
    bindingWrite.mockClear();

    await coordinator.patch([
      {
        path: ['vaultRouter'],
        value: {
          defaultVaultId: 'primary',
          vaults: [
            {
              id: 'primary',
              name: 'Primary',
              vault: 'Primary',
              httpsUrl: '',
              httpUrl: '',
              apiKey: ''
            }
          ]
        }
      }
    ]);

    expect(journalWrite.mock.invocationCallOrder[0]).toBeLessThan(
      portableWrite.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
    expect(bindingWrite.mock.invocationCallOrder[0]).toBeLessThan(
      portableWrite.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
    expect(repository.bindings).toEqual({ version: 1, bindings: {} });
    expect(repository.raw).toEqual(originalRaw);
    expect(removeDirectory).toHaveBeenCalledWith('folder-old');
    await expect(storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)).resolves.toMatchObject({
      version: 3,
      phase: 'local-committed',
      remainingCleanupCandidates: ['folder-old']
    });

    await journal.recover();
    await expect(
      storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)
    ).resolves.toBeUndefined();
  });

  it('does not change bindings or synchronized state when the journal cannot become durable', async () => {
    const originalRaw: PlainStructuredObject = {
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      },
      opaqueRoot: { keep: true }
    };
    const repository = new VaultRawRepository(originalRaw);
    const authorized = authorizedFolder(originalRaw, 'folder-old', 'Old Folder');
    repository.bindings = authorized;
    const storage = createMemoryStorageService();
    const journal = createVaultJournal(storage, repository);
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>(commitPortable(repository));
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute },
      deviceLocalVaultCleanupJournal: journal
    });
    await coordinator.initialize();
    execute.mockClear();
    storage.local.set = vi.fn(() => Promise.reject(new Error('local storage unavailable')));

    await expect(
      coordinator.patch([
        {
          path: ['vaultRouter'],
          value: {
            defaultVaultId: 'primary',
            vaults: [
              {
                id: 'primary',
                name: 'Primary',
                vault: 'Primary',
                httpsUrl: '',
                httpUrl: '',
                apiKey: ''
              }
            ]
          }
        }
      ])
    ).rejects.toEqual(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));

    expect(execute).toHaveBeenCalledOnce();
    expect(repository.raw).toEqual(originalRaw);
    expect(repository.bindings).toEqual(authorized);
  });

  it('lets two fresh coordinator instances resume one durable cleanup transaction', async () => {
    const portablePreimage = { opaqueRoot: { keep: true } };
    const portableProposal = { opaqueRoot: { keep: false } };
    const repository = new VaultRawRepository(portablePreimage);
    repository.bindings = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    const storage = createMemoryStorageService();
    const removeDirectory = vi
      .fn<(folderId: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('indexeddb transaction aborted'))
      .mockResolvedValue(undefined);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const seedJournal = createVaultJournal(storage, repository, removeDirectory);
    await seedJournal.prepare({
      transactionId: 'operation-crashed',
      previousBindings: repository.bindings,
      proposedBindings: { version: 1, bindings: {} },
      portablePreimage,
      portableProposal,
      writeRequired: true,
      privacyRestoreTarget: privacy0,
      privacyForwardTarget: privacy0,
      privacyWriteRequired: false
    });
    await seedJournal.beginForward();
    repository.raw = portableProposal;

    const first = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute: commitPortable(repository) },
      deviceLocalVaultCleanupJournal: createVaultJournal(storage, repository, removeDirectory)
    });
    await expect(first.initialize()).rejects.toMatchObject({ code: 'OPTIONS_STORAGE_FAILURE' });
    await expect(storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)).resolves.toMatchObject({
      phase: 'local-committed',
      remainingCleanupCandidates: ['folder-old']
    });

    const second = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute: commitPortable(repository) },
      deviceLocalVaultCleanupJournal: createVaultJournal(storage, repository, removeDirectory)
    });
    await second.initialize();

    expect(removeDirectory).toHaveBeenCalledTimes(2);
    await expect(
      storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)
    ).resolves.toBeUndefined();
    expect(warning).toHaveBeenCalled();
  });

  it('retries a rejected initialization on the next command using the same FIFO', async () => {
    const portablePreimage = { opaqueRoot: { keep: true } };
    const portableProposal = { opaqueRoot: { keep: false } };
    const repository = new VaultRawRepository(portablePreimage);
    repository.bindings = {
      version: 1,
      bindings: { primary: { folderId: 'folder-old', folderName: 'Old Folder' } }
    };
    const storage = createMemoryStorageService();
    const removeDirectory = vi
      .fn<(folderId: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('indexeddb transaction aborted'))
      .mockResolvedValue(undefined);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const journal = createVaultJournal(storage, repository, removeDirectory);
    warning.mockClear();
    await journal.prepare({
      transactionId: 'operation-crashed',
      previousBindings: repository.bindings,
      proposedBindings: { version: 1, bindings: {} },
      portablePreimage,
      portableProposal,
      writeRequired: true,
      privacyRestoreTarget: privacy0,
      privacyForwardTarget: privacy0,
      privacyWriteRequired: false
    });
    await journal.beginForward();
    repository.raw = portableProposal;
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>(commitPortable(repository));
    const recoverPrivacy = vi.fn(() => Promise.resolve());
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { recover: recoverPrivacy, execute },
      deviceLocalVaultCleanupJournal: journal
    });

    const firstInitialization = coordinator.initialize();
    expect(coordinator.initialize()).toBe(firstInitialization);
    await expect(firstInitialization).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    await expect(
      coordinator.patch([{ path: ['interfaceTheme'], value: 'dark' }])
    ).resolves.toMatchObject({ snapshot: { interfaceTheme: 'dark' } });

    expect(recoverPrivacy).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls.map(([command]) => command.kind)).toEqual(['migrate', 'patch']);
    expect(removeDirectory).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenCalledOnce();
    await expect(
      storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)
    ).resolves.toBeUndefined();
  });

  it('cancels a pending cleanup intent when the same handle is rebound through the FIFO', async () => {
    const originalRaw: PlainStructuredObject = {
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      }
    };
    const repository = new VaultRawRepository(originalRaw);
    const storage = createMemoryStorageService();
    await storage.local.set(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY, {
      version: 1,
      folderIds: ['folder-old']
    });
    const removeDirectory = vi.fn(() => Promise.resolve());
    const journal = createVaultJournal(storage, repository, removeDirectory);
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>(commitPortable(repository));
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute },
      deviceLocalVaultCleanupJournal: journal
    });

    await coordinator.patch([
      {
        path: ['vaultRouter'],
        value: {
          defaultVaultId: 'primary',
          vaults: [
            {
              id: 'primary',
              name: 'Primary',
              vault: 'Primary',
              httpsUrl: '',
              httpUrl: '',
              apiKey: '',
              localFolderId: 'folder-old',
              localFolderName: 'Old Folder'
            }
          ]
        }
      }
    ]);

    expect(repository.bindings).toEqual({
      version: 1,
      bindings: {
        primary: {
          folderId: 'folder-old',
          folderName: 'Old Folder',
          targetDigest: expectedTargetDigest
        }
      }
    });
    await expect(
      storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)
    ).resolves.toBeUndefined();
    expect(removeDirectory).not.toHaveBeenCalled();
  });

  it('stores privacy patches locally and scrubs the synchronized mirror', async () => {
    let portable: PlainStructuredObject = {
      interfaceTheme: 'system',
      privacyPreferences: {
        analytics: false,
        errorReporting: true,
        debugMode: false
      },
      opaqueRoot: { keep: true }
    };
    const repository = new RawRepository(portable);
    let privacy = { analytics: false, errorReporting: false, debugMode: false };
    const execute = vi.fn<DeviceLocalPrivacyCommitter['execute']>((command, applyCommand) => {
      const mutation = applyCommand({ ...portable, privacyPreferences: privacy }, command);
      if (
        command.kind === 'patch' &&
        command.patches.some((patch: OptionsPatch) => patch.path[0] === 'privacyPreferences')
      ) {
        privacy = clone(decodeStoredOptions(mutation.next).runtime.privacyPreferences);
      }
      portable = { ...mutation.next };
      delete portable.privacyPreferences;
      repository.raw = clone(portable);
      return Promise.resolve({ raw: portable, privacy, didWrite: true });
    });
    const coordinatorOptions = {
      yieldAfterWrite: () => Promise.resolve(),
      deviceLocalPrivacyCommitter: { execute }
    };
    const coordinator = createCoordinator(repository, coordinatorOptions);

    const result = await coordinator.patch([
      { path: ['privacyPreferences', 'analytics'], value: true },
      { path: ['privacyPreferences', 'errorReporting'], value: false },
      { path: ['privacyPreferences', 'debugMode'], value: true }
    ]);

    expect(repository.raw).toEqual({
      interfaceTheme: 'system',
      opaqueRoot: { keep: true }
    });
    expect(result.snapshot.privacyPreferences).toEqual({
      analytics: true,
      errorReporting: false,
      debugMode: false
    });

    const replacement = await coordinator.replace({ interfaceTheme: 'dark' });
    expect(repository.raw).toEqual({ interfaceTheme: 'dark' });
    expect(replacement.snapshot.privacyPreferences).toEqual(privacy);
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('rolls back staged privacy when the synchronized scrub fails', async () => {
    const originalRaw = {
      privacyPreferences: { analytics: false, errorReporting: false, debugMode: false },
      opaqueRoot: { keep: true }
    };
    const repository = new RawRepository(originalRaw);
    repository.failNextWrite = true;
    const execute: DeviceLocalPrivacyCommitter['execute'] = vi.fn(() =>
      Promise.reject(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'))
    );
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute }
    });

    await expect(
      coordinator.patch([{ path: ['privacyPreferences', 'analytics'], value: true }])
    ).rejects.toEqual(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));

    expect(repository.raw).toEqual(originalRaw);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('restores the synchronized mirror when the local privacy commit fails', async () => {
    const originalRaw = {
      privacyPreferences: { analytics: false, errorReporting: false, debugMode: false },
      opaqueRoot: { keep: true }
    };
    const repository = new RawRepository(originalRaw);
    const execute: DeviceLocalPrivacyCommitter['execute'] = vi.fn(async () => {
      await repository.writeRaw({ opaqueRoot: { keep: true } });
      await repository.writeRaw(originalRaw);
      throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
    });
    const coordinator = createCoordinator(repository, {
      deviceLocalPrivacyCommitter: { execute }
    });

    await expect(
      coordinator.patch([{ path: ['privacyPreferences', 'analytics'], value: true }])
    ).rejects.toEqual(new OptionsMutationError('OPTIONS_STORAGE_FAILURE'));

    expect(repository.raw).toEqual(originalRaw);
    expect(repository.writes).toEqual([{ opaqueRoot: { keep: true } }, originalRaw]);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('serializes disjoint patches and preserves opaque or malformed untouched roots', async () => {
    const repository = new RawRepository({
      templates: { article: 'Before' },
      fragmentClipper: { captureContext: false },
      opaqueRoot: { keep: ['opaque', 1] },
      rest: { apiKey: { malformed: true } }
    });
    const coordinator = createCoordinator(repository);

    await Promise.all([
      coordinator.patch([{ path: ['templates', 'article'], value: 'After' }]),
      coordinator.patch([{ path: ['fragmentClipper', 'captureContext'], value: true }])
    ]);

    expect(repository.raw).toMatchObject({
      templates: { article: 'After' },
      fragmentClipper: { captureContext: true },
      opaqueRoot: { keep: ['opaque', 1] },
      rest: { apiKey: { malformed: true } }
    });
    expect(repository.writes).toHaveLength(2);
  });

  it('serializes same-root patches in arrival order and skips deep-equal writes', async () => {
    const repository = new RawRepository({ templates: { article: 'Before' } });
    const coordinator = createCoordinator(repository);

    await Promise.all([
      coordinator.patch([{ path: ['templates', 'article'], value: 'First' }]),
      coordinator.patch([{ path: ['templates', 'article'], value: 'Second' }])
    ]);
    const noOp = await coordinator.patch([{ path: ['templates', 'article'], value: 'Second' }]);

    expect(repository.raw).toEqual({ templates: { article: 'Second' } });
    expect(repository.writes).toHaveLength(2);
    expect(noOp.didWrite).toBe(false);
  });

  it('strictly replaces the raw root instead of preserving opaque values', async () => {
    const repository = new RawRepository({ opaqueRoot: { keep: true } });
    const coordinator = createCoordinator(repository);

    const result = await coordinator.replace({ interfaceTheme: 'dark' });

    expect(repository.raw).toEqual({ interfaceTheme: 'dark' });
    expect(result.snapshot.interfaceTheme).toBe('dark');
    expect(result.rawSignature).toMatch(/^fnv1a32:[0-9a-f]{8}:\d+$/u);
  });

  it('counts the storage key envelope in the conservative quota preflight', async () => {
    const next = { templates: { article: 'A' } };
    const valueBytes = new TextEncoder().encode(JSON.stringify(next)).byteLength;
    const envelopeBytes = new TextEncoder().encode(JSON.stringify({ options: next })).byteLength;
    expect(envelopeBytes).toBeGreaterThan(valueBytes);
    const repository = new RawRepository({});
    const coordinator = createCoordinator(repository, {
      quotaBytesPerItem: envelopeBytes - 1
    });

    await expect(
      coordinator.patch([{ path: ['templates', 'article'], value: 'A' }])
    ).rejects.toMatchObject({ code: 'OPTIONS_QUOTA_EXCEEDED' });
    expect(repository.writes).toHaveLength(0);
  });

  it('rebases twice against observed drift and reports a stable conflict after continued loss', async () => {
    const repository = new RawRepository({ templates: { article: 'Before' } });
    let driftCount = 0;
    const coordinator = createCoordinator(repository, {
      yieldAfterWrite: () =>
        new Promise<void>((resolve) => {
          driftCount += 1;
          repository.raw = { templates: { article: `Remote ${driftCount}` } };
          resolve();
        })
    });

    await expect(
      coordinator.patch([{ path: ['templates', 'article'], value: 'Local' }])
    ).rejects.toEqual(new OptionsMutationError('EXTERNAL_SYNC_CONFLICT'));
    expect(repository.writes).toHaveLength(3);
  });

  it('accepts disjoint external drift when the touched result survives readback', async () => {
    const repository = new RawRepository({ templates: { article: 'Before' } });
    const coordinator = createCoordinator(repository, {
      yieldAfterWrite: async () => {
        const current = repository.raw;
        repository.raw = {
          ...(typeof current === 'object' && current !== null && !Array.isArray(current)
            ? current
            : {}),
          remoteOpaque: { preserved: true }
        };
      }
    });

    await coordinator.patch([{ path: ['templates', 'article'], value: 'Local' }]);

    expect(repository.raw).toEqual({
      templates: { article: 'Local' },
      remoteOpaque: { preserved: true }
    });
    expect(repository.writes).toHaveLength(1);
  });

  it('does not let a stale lossless migration overwrite a newer user edit', async () => {
    const repository = new RawRepository({
      fragmentClipper: { selectionModifierEnabled: false, selectionModifierKeys: ['shift'] }
    });
    let injected = false;
    const coordinator = createCoordinator(repository, {
      yieldAfterWrite: async () => {
        if (injected) return;
        injected = true;
        repository.raw = {
          fragmentClipper: {
            selectionTriggerMode: 'modifier',
            selectionModifierKeys: ['shift']
          }
        };
      }
    });

    const result = await coordinator.migrate();

    expect(result.snapshot.fragmentClipper.selectionTriggerMode).toBe('modifier');
    expect(repository.raw).toMatchObject({
      fragmentClipper: { selectionTriggerMode: 'modifier' }
    });
  });

  it('recovers the FIFO after a storage failure', async () => {
    const repository = new RawRepository({ interfaceTheme: 'system' });
    repository.failNextWrite = true;
    const coordinator = createCoordinator(repository);

    await expect(
      coordinator.patch([{ path: ['interfaceTheme'], value: 'dark' }])
    ).rejects.toMatchObject({ code: 'OPTIONS_STORAGE_FAILURE' });
    await expect(
      coordinator.patch([{ path: ['interfaceTheme'], value: 'light' }])
    ).resolves.toMatchObject({ snapshot: { interfaceTheme: 'light' } });
  });

  it('exposes only the closed legacy usageStats root cleanup', async () => {
    const repository = new RawRepository({
      usageStats: { aiChatSaves: 1 },
      opaqueRoot: { keep: true }
    });
    const coordinator = createCoordinator(repository);

    await coordinator.deleteLegacyUsageStatsRoot();

    expect(repository.raw).toEqual({ opaqueRoot: { keep: true } });
  });

  it('adapts background callers directly onto the same coordinator', async () => {
    const repository = new RawRepository({
      fragmentClipper: { selectionModifierEnabled: true, selectionModifierKeys: ['shift'] }
    });
    const coordinator = createCoordinator(repository);
    const listener = vi.fn<(options: CompleteOptions) => void>();
    const stop = vi.fn();
    const reader = {
      get: () => Promise.resolve(decodeStoredOptions(repository.raw).runtime),
      readDecoded: () => Promise.resolve(decodeStoredOptions(repository.raw)),
      onChange: vi.fn((callback: (options: CompleteOptions) => void) => {
        callback(decodeStoredOptions(repository.raw).runtime);
        return stop;
      })
    };
    const options = createBackgroundOptionsRepository(reader, coordinator);

    expect((await options.get()).fragmentClipper.selectionTriggerMode).toBe('modifier');
    await options.patch({ path: ['interfaceTheme'], value: 'dark' });
    await options.replace({ interfaceTheme: 'light' });
    const unsubscribe = options.onChange(listener);

    expect(repository.writes).toHaveLength(3);
    expect(repository.raw).toEqual({ interfaceTheme: 'light' });
    expect(reader.onChange).toHaveBeenCalledWith(listener);
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe('synchronized routing pages', () => {
  function router(count: number, prefix = '文档') {
    const rules: RoutingRule[] = Array.from({ length: count }, (_, i) => ({
      id: 'rule-' + i,
      type: 'url-pattern',
      pattern: prefix + '/section-' + i + '/',
      vaultId: 'work',
      priority: i,
      enabled: true
    }));
    return {
      defaultVaultId: 'work',
      vaults: [
        {
          id: 'work',
          vault: 'Work',
          name: 'Work',
          httpsUrl: '',
          httpUrl: '',
          apiKey: 'fixture',
          rules: rules.slice(1)
        }
      ],
      rules: rules.slice(0, 1)
    };
  }
  function migrated(count: number, prefix = '文档') {
    const { vaults, rules, defaultVaultId } = router(count, prefix);
    return { defaultVaultId, vaults: vaults.map((v) => ({ ...v, rules: [...v.rules, ...rules] })) };
  }
  function client(storage: ReturnType<typeof createMemoryStorageService>) {
    const repo = new ChromeOptionsRepository(storage);
    const committer = createDeviceLocalPrivacyCommitter(storage, repo);
    const coordinator = createCoordinator(repo, {
      deviceLocalPrivacyCommitter: committer,
      deviceLocalVaultCleanupJournal: createConcreteVaultJournal(
        storage,
        repo,
        committer,
        async () => {}
      )
    });
    return {
      repo,
      coordinator,
      save: (count: number, prefix?: string) =>
        coordinator.patch([{ path: ['vaultRouter'], value: router(count, prefix) }])
    };
  }
  const key = 'zendio.vaultRules.v1.0';
  async function seed(
    storage: ReturnType<typeof createMemoryStorageService>,
    count: number,
    prefix?: string
  ) {
    const { vaultRouter, pages } = await legacyRoutingPages(router(count, prefix));
    await storage.sync.setMany({ ...pages, options: { interfaceTheme: 'dark', vaultRouter } });
  }
  it.each([' team ', 'team ', '\u3000team'])(
    'round-trips a directory only on the exact vault ID %j',
    async (id) => {
      const storage = createMemoryStorageService();
      const { coordinator, repo } = client(storage);
      const row = {
        name: 'Team',
        vault: 'Team',
        httpsUrl: '',
        httpUrl: '',
        apiKey: '',
        enabled: true
      };
      const first = { ...row, id: 'team' };
      const second = { ...row, id, name: 'Other', vault: 'Other' };
      const vaultRouter = { defaultVaultId: first.id, vaults: [first, second], rules: [] };
      await coordinator.replace({ vaultRouter });
      const before = (await repo.get()).vaultRouter;
      if (!before) throw new Error('missing test router');
      const changed = {
        ...vaultRouter,
        vaults: [first, { ...second, localFolderId: 'second-only', localFolderName: 'Second Only' }]
      };
      const result = await coordinator.patch(
        [{ path: ['vaultRouter'], value: changed }],
        [{ path: ['vaultRouter'], value: before }]
      );
      const restarted = client(storage);
      await restarted.coordinator.initialize();
      for (const snapshot of [result.snapshot, await repo.get(), await restarted.repo.get()]) {
        expect(snapshot.vaultRouter?.vaults[0]?.localFolderId).toBeUndefined();
        expect(snapshot.vaultRouter?.vaults[1]?.localFolderId).toBe('second-only');
        expect(snapshot.rest.localFolderId).toBeUndefined();
      }
      expect(Object.keys((await restarted.repo.readVaultBindings()).bindings)).toEqual([second.id]);
      expect(await storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY)).toBeUndefined();
    }
  );

  it('keeps an inline router intact when a theme change alone would cross the sync limit', async () => {
    const storage = createMemoryStorageService();
    const { coordinator } = client(storage);
    const vaultRouter = router(1);
    const before = { vaultRouter };
    const bytes = new TextEncoder().encode(JSON.stringify({ options: before })).length;
    const first = vaultRouter.rules[0];
    if (!first) throw new Error('Missing first rule');
    first.description = '';
    const overhead = new TextEncoder().encode(JSON.stringify({ options: before })).length - bytes;
    first.description = 'x'.repeat(8185 - bytes - overhead);
    await storage.sync.set('options', before);
    expect(new TextEncoder().encode(JSON.stringify({ options: before })).length).toBe(8185);
    await expect(
      coordinator.patch([{ path: ['interfaceTheme'], value: 'dark' }])
    ).rejects.toMatchObject({ code: 'OPTIONS_QUOTA_EXCEEDED' });
    expect(await storage.sync.get('options')).toEqual(before);
    expect(await storage.sync.get(key)).toBeUndefined();
  });
  it('rejects new oversized rules and imports, but reads and shrinks old paged configurations', async () => {
    const storage = createMemoryStorageService();
    const one = client(storage);
    await one.save(2);
    const before = await storage.sync.get('options');
    await expect(one.save(100)).rejects.toMatchObject({ code: 'OPTIONS_QUOTA_EXCEEDED' });
    await expect(one.coordinator.replace({ vaultRouter: router(100) })).rejects.toMatchObject({
      code: 'OPTIONS_QUOTA_EXCEEDED'
    });
    expect(await storage.sync.get('options')).toEqual(before);
    expect(await storage.sync.get(key)).toBeUndefined();
    await seed(storage, 180, '📓');
    const second = client(storage);
    const snapshot = await second.repo.get();
    expect(snapshot.vaultRouter).toMatchObject(migrated(180, '📓'));
    expect(snapshot.interfaceTheme).toBe('dark');
    const backup = normalizeOptionsForTransfer(snapshot, { mode: 'fullBackup' });
    const portable = normalizeOptionsForTransfer(snapshot, { mode: 'portable' });
    expect(JSON.stringify(backup)).not.toContain('__zendioVaultRulesV1');
    expect(portable.vaultRouter?.vaults[0]?.apiKey).toBe('');
    expect(portable.vaultRouter?.vaults[0]?.rules).toEqual(snapshot.vaultRouter?.vaults[0]?.rules);
    await second.save(1);
    expect((await one.repo.get()).vaultRouter).toMatchObject(migrated(1));
    expect(await storage.sync.get(key)).toBeNull();
  });

  it.each([false, true])(
    'remembers a removed local target after restart even with another valid folder=%s',
    async (another) => {
      const storage = createMemoryStorageService();
      await storage.sync.set('options', { vaultRouter: router(1) });
      await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, {
        version: 1,
        bindings: {
          old: { folderId: 'original', folderName: 'Local' },
          ...(another
            ? authorizedFolder({ vaultRouter: router(1) }, 'second', 'Other').bindings
            : {})
        }
      });
      const { coordinator } = client(storage);
      await coordinator.initialize();
      const restart = client(storage);
      await restart.coordinator.initialize();
      expect((await restart.repo.get()).localFolderReview).toBe(true);
      expect(await storage.sync.get('options')).not.toHaveProperty('localFolderReview');
      if (another)
        expect((await restart.repo.get()).vaultRouter?.vaults[0]?.localFolderId).toBe('second');
      const target = router(1);
      const picked = {
        ...target,
        vaults: target.vaults.map((row) => ({
          ...row,
          localFolderId: 'fresh',
          localFolderName: 'New'
        }))
      };
      await restart.coordinator.patch([{ path: ['vaultRouter'], value: picked }]);
      const approved = await restart.repo.get();
      expect(approved.localFolderReview).toBeUndefined();
      expect(approved.vaultRouter?.vaults[0]?.localFolderId).toBe('fresh');
    }
  );
  it('selects root and nested occurrences by position without losing order, owners, priority or disabled state', async () => {
    const storage = createMemoryStorageService();
    const { coordinator } = client(storage);
    await coordinator.initialize();
    const vaultRouter = router(100);
    const first = vaultRouter.vaults[0];
    if (!first) throw Error('Missing row');
    const candidate = first.rules[1];
    if (!candidate) throw Error('Missing rule');
    const other = {
      ...first,
      id: 'other',
      name: 'Other',
      rules: [{ ...candidate, vaultId: 'other' }]
    };
    const root = vaultRouter.rules[0];
    const nested = first.rules[0];
    if (!nested || !root) throw Error('Missing rules');
    nested.id = root.id;
    nested.enabled = false;
    const legacy = await legacyRoutingPages({ ...vaultRouter, vaults: [first, other] });
    const original = { options: { vaultRouter: legacy.vaultRouter }, ...legacy.pages };
    await storage.sync.setMany(original);
    const view = await readRoutingReview(storage);
    const request: RoutingChoice = {
      kind: 'routingReview',
      action: 'migrate',
      key: RECOVERY_KEY,
      expected: view.expected
    };
    for (const positions of [[], [0, 0], [2, 1], [101], [-1], [1.5]]) {
      await expect(coordinator.resolveRouting({ ...request, positions })).rejects.toMatchObject({
        code: 'OPTIONS_REPLACEMENT_REJECTED'
      });
      expect(await readRoutingReview(storage)).toEqual(view);
    }
    const stale = { ...request, positions: [0, 1, 3, 100] };
    await storage.sync.set(key, null);
    await expect(coordinator.resolveRouting(stale)).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    await storage.sync.setMany(original);
    await coordinator.resolveRouting(stale);
    expect(await storage.sync.get('options')).toMatchObject({
      vaultRouter: {
        rules: [root],
        vaults: [{ rules: [nested, first.rules[2]] }, { rules: other.rules }]
      }
    });
    expect(await storage.local.get(RECOVERY_KEY)).toEqual(original);
  });
  it.each([DEVICE_LOCAL_VAULT_BINDINGS_KEY, 'zendio.folderReview.v1'])(
    'rejects decisions predating a change to %s',
    async (localKey) => {
      const storage = createMemoryStorageService();
      const { coordinator } = client(storage);
      await coordinator.initialize();
      const original = { vaultRouter: router(1) };
      await storage.sync.set('options', original);
      const incoming = { incoming: { options: { vaultRouter: router(3) } } };
      await storage.local.set(ROUTING_CONFLICT_KEY, incoming);
      const { expected } = await readRoutingReview(storage);
      await storage.local.set(
        localKey,
        localKey === DEVICE_LOCAL_VAULT_BINDINGS_KEY ? { version: 1, bindings: {} } : true
      );
      await expect(
        coordinator.resolveRouting({
          kind: 'routingReview',
          action: 'restore',
          key: ROUTING_CONFLICT_KEY,
          expected,
          positions: [0, 2]
        })
      ).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
      expect(await storage.sync.get('options')).toEqual(original);
      expect(await storage.local.get(ROUTING_CONFLICT_KEY)).toEqual(incoming);
      expect(await storage.local.get(RECOVERY_KEY)).toBeUndefined();
    }
  );
  it('checks the reviewed copy through the final sync read and keeps the newer local version', async () => {
    const storage = createMemoryStorageService();
    const { coordinator } = client(storage);
    await coordinator.initialize();
    const original = { vaultRouter: router(1) };
    const changed = { incoming: { options: { vaultRouter: router(3) } } };
    await storage.sync.set('options', original);
    const first = { incoming: { options: { vaultRouter: router(2) } } };
    await storage.local.set(ROUTING_CONFLICT_KEY, first);
    const { expected } = await readRoutingReview(storage);
    const stop = vi.fn();
    vi.spyOn(storage.local, 'watchAll').mockImplementationOnce((notify) => {
      const get = storage.sync.getMany.bind(storage.sync);
      vi.spyOn(storage.sync, 'getMany').mockImplementationOnce(async (keys) => {
        const data = await get(keys);
        await storage.local.set(ROUTING_CONFLICT_KEY, changed);
        notify({ [ROUTING_CONFLICT_KEY]: { oldValue: first, newValue: changed } });
        return data;
      });
      return stop;
    });
    await expect(
      coordinator.resolveRouting({
        kind: 'routingReview',
        action: 'restore',
        key: ROUTING_CONFLICT_KEY,
        expected,
        positions: [1]
      })
    ).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
    expect(await storage.sync.get('options')).toEqual(original);
    expect(await storage.local.get(ROUTING_CONFLICT_KEY)).toEqual(changed);
    expect(stop).toHaveBeenCalledOnce();
  });
  it('keeps small legacy pages read-only until a reviewed migration and archives the preimage', async () => {
    const storage = createMemoryStorageService();
    await seed(storage, 2);
    const { coordinator } = client(storage);
    const before = await readRoutingReview(storage);
    await coordinator.initialize();
    await expect(
      coordinator.patch([{ path: ['interfaceTheme'], value: 'light' }])
    ).rejects.toMatchObject({ code: 'OPTIONS_QUOTA_EXCEEDED' });
    expect(await readRoutingReview(storage)).toEqual(before);
    await coordinator.resolveRouting({
      kind: 'routingReview',
      action: 'migrate',
      key: RECOVERY_KEY,
      expected: before.expected
    });
    expect(await storage.sync.get(key)).toBeNull();
    expect(await storage.local.get(RECOVERY_KEY)).toEqual(before.current);
  });

  it('preserves both collisions on quota, stale review, pending transactions and failed writes; only pops one confirmed copy', async () => {
    const storage = createMemoryStorageService();
    const { coordinator } = client(storage);
    await coordinator.initialize();
    const setup = { vaultRouter: router(1), interfaceTheme: 'light' };
    await storage.sync.set('options', setup);
    const local = storage.local;
    const older = { incoming: { options: { vaultRouter: router(2), interfaceTheme: 'dark' } } };
    const latest = { incoming: { options: { vaultRouter: router(150) } } };
    await archiveRoutingCopy(local, ROUTING_CONFLICT_KEY, older);
    const choice = async (action: RoutingChoice['action']): Promise<RoutingChoice> => ({
      kind: 'routingReview',
      action,
      key: ROUTING_CONFLICT_KEY,
      expected: (await readRoutingReview(storage)).expected
    });
    const stale = await choice('retain');
    await archiveRoutingCopy(local, ROUTING_CONFLICT_KEY, latest);
    await expect(coordinator.resolveRouting(stale)).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    await expect(coordinator.resolveRouting(await choice('restore'))).rejects.toMatchObject({
      code: 'OPTIONS_QUOTA_EXCEEDED'
    });
    const pending = 'deviceLocalVaultCleanupJournal';
    await local.set(pending, { phase: 'compensating' });
    await expect(coordinator.resolveRouting(await choice('retain'))).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    await local.remove(pending);
    expect(await local.get(ROUTING_CONFLICT_KEY)).toEqual({ ...latest, olderCopies: [older] });
    await expect(
      coordinator.resolveRouting({ ...(await choice('delete')), index: 1 })
    ).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
    const secondReview = await readRoutingReview(storage);
    await coordinator.resolveRouting(await choice('retain'));
    expect(await readRoutingReview(storage)).toEqual(secondReview);
    await coordinator.resolveRouting({ ...(await choice('delete')), index: 1 });
    expect(await local.get(ROUTING_CONFLICT_KEY)).toEqual(latest);
    await archiveRoutingCopy(local, ROUTING_CONFLICT_KEY, older);
    await expect(
      coordinator.resolveRouting({ ...(await choice('delete')), index: 1 })
    ).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
    const pendingReview = await readRoutingReview(storage);
    await coordinator.resolveRouting(await choice('retain'));
    expect(await readRoutingReview(storage)).toEqual(pendingReview);
    await coordinator.resolveRouting({ ...(await choice('delete')), index: 1 });
    expect(await local.get(ROUTING_CONFLICT_KEY)).toEqual(older);
    const first = await choice('restore');
    await storage.sync.set('options', { ...setup, interfaceTheme: 'system' });
    await expect(coordinator.resolveRouting(first)).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    const failure = vi.spyOn(storage.sync, 'set').mockRejectedValueOnce(new Error('offline'));
    await expect(coordinator.resolveRouting(await choice('restore'))).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    failure.mockRestore();
    expect(await local.get(ROUTING_CONFLICT_KEY)).toEqual(older);
    await coordinator.resolveRouting(await choice('restore'));
    expect(await storage.sync.get('options')).toMatchObject({ interfaceTheme: 'dark' });
    expect(await local.get(RECOVERY_KEY)).toMatchObject({ options: { interfaceTheme: 'system' } });
    await coordinator.resolveRouting(await choice('delete'));
    expect(await local.get(ROUTING_CONFLICT_KEY)).toBeUndefined();
  });
  it('rejects incomplete or mixed generations and recovers when the right page arrives', async () => {
    const storage = createMemoryStorageService();
    const { repo } = client(storage);
    await seed(storage, 100);
    const old = await storage.sync.get(key);
    await seed(storage, 100, 'new');
    const current = await storage.sync.get<PlainStructuredObject>(key);
    if (!current) throw new Error('Page missing');
    await storage.sync.set(key, { ...current, checksum: -1 });
    await expect(repo.get()).rejects.toThrow();
    await storage.sync.remove(key);
    await expect(repo.readRaw()).rejects.toThrow();
    await storage.sync.set(key, old);
    await expect(repo.get()).rejects.toThrow();
    await storage.sync.set(key, current);
    expect((await repo.get()).vaultRouter).toMatchObject(migrated(100, 'new'));
  });

  it('publishes once when a delayed rules page completes a pending generation', async () => {
    const storage = createMemoryStorageService();
    const { repo } = client(storage);
    await seed(storage, 100);
    const page = await storage.sync.get(key);
    await storage.sync.remove(key);
    const watch = vi.spyOn(storage.sync, 'watchAll');
    const failure = vi.spyOn(console, 'error').mockImplementation(() => {});
    const listener = vi.fn<(options: CompleteOptions) => void>();
    const stop = repo.onChange(listener);
    try {
      await vi.waitFor(() =>
        expect(failure).toHaveBeenCalledWith(
          expect.stringContaining('Failed to emit initial state'),
          expect.any(Error)
        )
      );
      expect(listener).not.toHaveBeenCalled();
      const notify = watch.mock.calls[0]?.[0];
      if (!notify) throw new Error('Missing rules page observer');
      await storage.sync.set(key, page);
      notify({ [key]: { newValue: page } });
      await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
      expect(listener.mock.calls[0]?.[0].vaultRouter).toMatchObject(migrated(100));
    } finally {
      stop();
      watch.mockRestore();
      failure.mockRestore();
    }
  });

  it('rejects oversize proposals before any write and preserves the previous rules', async () => {
    const storage = createMemoryStorageService();
    const { repo, save, coordinator } = client(storage);
    await seed(storage, 100);
    const batch = vi.spyOn(storage.sync, 'setMany');
    await expect(save(600)).rejects.toMatchObject({ code: 'OPTIONS_QUOTA_EXCEEDED' });
    await expect(
      coordinator.patch([{ path: ['templates', 'article'], value: 'x'.repeat(8300) }])
    ).rejects.toMatchObject({ code: 'OPTIONS_QUOTA_EXCEEDED' });
    expect(batch).not.toHaveBeenCalled();
    expect((await repo.get()).vaultRouter).toMatchObject(migrated(100));
  });

  async function recoveryId(repo: ChromeOptionsRepository) {
    try {
      await repo.get();
    } catch (error) {
      if (error instanceof IncompleteRoutingError && error.snapshotId) return error.snapshotId;
      throw error;
    }
    throw new Error('expected damaged routing snapshot');
  }

  async function recovery(
    storage: ReturnType<typeof createMemoryStorageService>,
    coordinator: OptionsMutationCoordinator
  ) {
    const recoverySnapshot = await recoveryId(new ChromeOptionsRepository(storage));
    return (replacement: Parameters<OptionsMutationCoordinator['replace']>[0]) =>
      coordinator.execute({ kind: 'replace', replacement, recoverySnapshot });
  }

  it.each(['missing', 'mixed'])(
    'restores a verified inline backup over a %s page without publishing partial rules',
    async (fault) => {
      const storage = createMemoryStorageService();
      await seed(storage, 100);
      const original = await storage.sync.get(key);
      if (fault === 'missing') await storage.sync.remove(key);
      else await storage.sync.set(key, (await legacyRoutingPages(router(100, 'other'))).pages[key]);
      const { repo, coordinator } = client(storage);
      await expect(repo.get()).rejects.toThrow();
      await expect(
        coordinator.patch([{ path: ['interfaceTheme'], value: 'dark' }])
      ).rejects.toMatchObject({ code: 'OPTIONS_STORAGE_FAILURE' });
      const backup = { vaultRouter: router(2) };
      const restore = await recovery(storage, coordinator);
      await expect(coordinator.replace(backup)).rejects.toMatchObject({
        code: 'OPTIONS_STORAGE_FAILURE'
      });
      await restore(backup);
      expect((await repo.get()).vaultRouter).toMatchObject(migrated(2));
      await storage.sync.set(key, original);
      expect((await repo.get()).vaultRouter).toMatchObject(migrated(2));
      await expect(restore(backup)).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
      expect((await repo.get()).vaultRouter).toMatchObject(migrated(2));
    }
  );

  it('preserves local privacy, folder bindings and a copy of the torn snapshot, even across a failed restore', async () => {
    const storage = createMemoryStorageService();
    const { coordinator } = client(storage);
    const consent = { ...privacy0, timestamp: 100, version: '1.0' };
    const bindings = authorizedFolder({ vaultRouter: router(2) }, 'stored', 'Local');
    expect(bindings.bindings.work?.targetDigest).toBeDefined();
    await storage.local.set(DEVICE_LOCAL_PRIVACY_CONSENT_KEY, consent);
    await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, bindings);
    await seed(storage, 100);
    await storage.sync.remove(key);
    const original = await storage.sync.get('options');
    const restore = await recovery(storage, coordinator);
    const backup = { vaultRouter: router(2), privacyPreferences: { ...privacy0, analytics: true } };
    await expect(restore({})).rejects.toMatchObject({
      code: 'OPTIONS_REPLACEMENT_REJECTED'
    });
    await expect(restore({ vaultRouter: router(100) })).rejects.toMatchObject({
      code: 'OPTIONS_QUOTA_EXCEEDED'
    });
    const failure = vi
      .spyOn(storage.sync, 'setMany')
      .mockRejectedValueOnce(new Error('interrupted'));
    await expect(restore(backup)).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    expect(await storage.sync.get('options')).toEqual(original);
    failure.mockRestore();
    const result = await restore(backup);
    expect(result.snapshot.privacyPreferences.analytics).toBe(false);
    expect(await storage.local.get(DEVICE_LOCAL_PRIVACY_CONSENT_KEY)).toEqual(consent);
    expect(await storage.local.get(DEVICE_LOCAL_VAULT_BINDINGS_KEY)).toEqual(bindings);
    expect(await storage.local.get('zendio.damagedRoutingSnapshot.v1')).toMatchObject({
      options: original
    });
    expect(JSON.stringify(await storage.sync.get('options'))).not.toContain('localFolderId');
  });

  it('keeps an ID-only legacy handle in the recovery archive without activating it even for identical rows', async () => {
    const storage = createMemoryStorageService();
    const { coordinator, repo } = client(storage);
    const previous = {
      version: 1,
      bindings: { work: { folderId: 'unverified', folderName: 'Local' } }
    };
    await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, previous);
    await seed(storage, 100);
    await storage.sync.remove(key);
    const restore = await recovery(storage, coordinator);
    const result = await restore({ vaultRouter: router(2) });
    for (const snapshot of [result.snapshot, await repo.get()]) {
      expect(snapshot.vaultRouter?.vaults[0]?.localFolderId).toBeUndefined();
      expect(snapshot.rest.localFolderId).toBeUndefined();
    }
    expect(await storage.local.get('zendio.damagedRoutingSnapshot.v1')).toMatchObject({
      previousBindings: previous
    });
  });

  it.each(['root', 'page'])(
    'detects %s drift during the last async recovery check',
    async (part) => {
      const storage = createMemoryStorageService();
      const { coordinator } = client(storage);
      await seed(storage, 100);
      const page = await storage.sync.get(key);
      await storage.sync.remove(key);
      const restore = await recovery(storage, coordinator);
      const read = storage.sync.getMany.bind(storage.sync);
      const remote = { vaultRouter: migrated(1, 'remote'), interfaceTheme: 'light' };
      let checks = 0;
      const hook = vi.spyOn(storage.sync, 'getMany').mockImplementation(async (keys) => {
        const damaged = await read(keys);
        if (++checks === 3) {
          if (part === 'root') await storage.sync.set('options', remote);
          else await storage.sync.set(key, page);
        }
        return damaged;
      });
      try {
        await expect(restore({ vaultRouter: router(2) })).rejects.toMatchObject({
          code: 'EXTERNAL_SYNC_CONFLICT'
        });
        const expected =
          part === 'root' ? remote : { vaultRouter: router(100), interfaceTheme: 'dark' };
        expect(await new SyncedOptionsStorage(storage.sync).read()).toEqual(expected);
      } finally {
        hook.mockRestore();
      }
    }
  );

  it('preserves the overwritten sync preimage locally if an interleaved write was already dispatched', async () => {
    const storage = createMemoryStorageService();
    const { coordinator } = client(storage);
    await seed(storage, 100);
    await storage.sync.remove(key);
    const restore = await recovery(storage, coordinator);
    const remote = { vaultRouter: migrated(2, 'remote'), interfaceTheme: 'light' };
    const set = storage.sync.setMany.bind(storage.sync);
    const stop = vi.fn();
    vi.spyOn(storage.sync, 'watchAll').mockImplementation((onChange) => {
      vi.spyOn(storage.sync, 'setMany').mockImplementationOnce(async (entries) => {
        await storage.sync.set('options', remote);
        await set(entries);
        onChange({ options: { oldValue: remote, newValue: entries.options } });
      });
      return stop;
    });
    await expect(restore({ vaultRouter: router(1) })).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(await storage.local.get('zendio.conflictingRoutingSnapshot.v1')).toMatchObject({
      incoming: { options: remote }
    });
  });

  it('abandons restoration when a delayed page completes the generation before the write', async () => {
    const storage = createMemoryStorageService();
    const { repo, coordinator } = client(storage);
    await seed(storage, 100);
    const original = await storage.sync.get(key);
    await storage.sync.remove(key);
    const restore = await recovery(storage, coordinator);
    const set = storage.local.set.bind(storage.local);
    vi.spyOn(storage.local, 'set').mockImplementation(async (name, value) => {
      await set(name, value);
      if (name === 'zendio.damagedRoutingSnapshot.v1') await storage.sync.set(key, original);
    });
    await expect(restore({ vaultRouter: router(2) })).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    expect((await repo.get()).vaultRouter).toMatchObject(migrated(100));
  });

  it.each(['inline', 'different-generation', 'same-generation-root-change', 'complete'])(
    'rejects stale recovery before it can touch local state: %s',
    async (drift) => {
      const storage = createMemoryStorageService();
      const { coordinator } = client(storage);
      await seed(storage, 100);
      const original = await storage.sync.get(key);
      await storage.sync.remove(key);
      const restore = await recovery(storage, coordinator);
      if (drift === 'inline') await storage.sync.set('options', { vaultRouter: migrated(2) });
      if (drift === 'different-generation') {
        await seed(storage, 100, 'remote');
        await storage.sync.remove(key);
      }
      if (drift === 'same-generation-root-change') {
        const before = await storage.sync.get<PlainStructuredObject>('options');
        await storage.sync.set('options', { ...before, interfaceTheme: 'light' });
      }
      if (drift === 'complete') await storage.sync.set(key, original);
      const current = await storage.sync.get('options');
      const consent = { ...privacy0, timestamp: 99, version: '1.0' };
      const bindings = { version: 1, bindings: { work: { folderName: 'local', folderId: 'old' } } };
      await storage.local.set(DEVICE_LOCAL_PRIVACY_CONSENT_KEY, consent);
      await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, bindings);
      await expect(
        restore({ vaultRouter: router(1), privacyPreferences: { ...privacy0, analytics: true } })
      ).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
      expect(await storage.sync.get('options')).toEqual(current);
      expect(await storage.local.get('zendio.damagedRoutingSnapshot.v1')).toBeUndefined();
      expect(await storage.local.get(DEVICE_LOCAL_PRIVACY_CONSENT_KEY)).toEqual(consent);
      expect(await storage.local.get(DEVICE_LOCAL_VAULT_BINDINGS_KEY)).toEqual(bindings);
    }
  );

  it.each(['default', 'work'])(
    'quarantines an incompatible folder binding when a backup reuses %s',
    async (id) => {
      const storage = createMemoryStorageService();
      const { repo, coordinator } = client(storage);
      const { vaults } = router(100);
      const prior = {
        ...vaults[0],
        id,
        name: 'Original',
        vault: 'Original',
        httpsUrl: getTestRestUrls('original.test').httpsUrl,
        httpUrl: '',
        apiKey: 'fixture-only'
      };
      const rules = router(100).vaults.flatMap((v) => v.rules.map((r) => ({ ...r, vaultId: id })));
      const legacy = await legacyRoutingPages({
        vaults: [{ ...prior, rules }],
        defaultVaultId: id
      });
      await storage.sync.setMany({ options: { vaultRouter: legacy.vaultRouter }, ...legacy.pages });
      await storage.sync.remove(key);
      const bindings = {
        version: 1,
        bindings: { [id]: { folderName: 'Original', folderId: 'old' } }
      };
      await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, bindings);
      const restore = await recovery(storage, coordinator);
      const backup = {
        vaultRouter: {
          defaultVaultId: id,
          vaults: [
            {
              ...prior,
              rules: [],
              name: 'Imported',
              vault: 'Imported',
              httpsUrl: getTestRestUrls('imported.test').httpsUrl
            }
          ]
        }
      };
      const interrupted = vi
        .spyOn(storage.sync, 'setMany')
        .mockRejectedValueOnce(new Error('recovery interrupted'));
      await expect(restore(backup)).rejects.toMatchObject({ code: 'OPTIONS_STORAGE_FAILURE' });
      interrupted.mockRestore();
      expect(await storage.local.get(DEVICE_LOCAL_VAULT_BINDINGS_KEY)).toEqual(bindings);
      const result = await restore(backup);
      for (const snap of [result.snapshot, await repo.get(), await client(storage).repo.get()]) {
        expect(snap.vaultRouter?.vaults[0]?.name).toBe('Imported');
        expect(snap.vaultRouter?.vaults[0]?.localFolderId).toBeUndefined();
        expect(snap.rest.localFolderId).toBeUndefined();
      }
      expect(await storage.local.get(DEVICE_LOCAL_VAULT_BINDINGS_KEY)).toEqual({
        version: 1,
        bindings: {}
      });
      expect(await storage.local.get('zendio.damagedRoutingSnapshot.v1')).toMatchObject({
        previousBindings: bindings
      });
    }
  );
});
