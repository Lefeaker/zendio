import type { RoutingRule } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryStorageService } from '@platform/preview/memoryStorage';
import { ChromeOptionsRepository } from '../../../src/infrastructure/repositories/ChromeOptionsRepository';
import { createDeviceLocalPrivacyCommitter } from '../../../src/background/services/deviceLocalPrivacyCommitter';
import { createOptionsMutationCoordinator } from '../../../src/background/services/optionsMutationCoordinator';
import {
  DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY as journalKey,
  DeviceLocalVaultCleanupJournal
} from '@shared/config/deviceLocalVaultCleanupJournal';
import {
  DeviceLocalVaultCleanupExecutor,
  DeviceLocalVaultLocalCommitter,
  DeviceLocalVaultRecoveryStorage
} from '@shared/config/deviceLocalVaultCleanupExecutor';
import {
  DEVICE_LOCAL_VAULT_IDENTITY_ALGORITHM,
  DEVICE_LOCAL_VAULT_RECOVERY_PROTOCOL,
  portableOptionsIdentity,
  type DeviceLocalVaultRecoveryTransactionV3
} from '@shared/config/deviceLocalVaultRecoveryTransaction';
import {
  captureDeviceLocalVaultBindings,
  DEVICE_LOCAL_VAULT_BINDINGS_KEY
} from '@shared/config/deviceLocalVaultBindings';
import { DEVICE_LOCAL_PRIVACY_CONSENT_KEY } from '@shared/config/deviceLocalPrivacy';
import { optionsEnvelopeBytes } from '@shared/config/routingStorage';
import { legacyRoutingPages } from '../../utils/legacyRoutingPages';

function router(count: number) {
  return {
    defaultVaultId: 'main',
    vaults: [{ id: 'main', name: 'Main', vault: 'Main', apiKey: '', httpsUrl: '', httpUrl: '' }],
    rules: Array.from(
      { length: count },
      (_, i): RoutingRule => ({
        id: 'k' + i,
        type: 'domain',
        pattern: 'example' + i + '.test',
        vaultId: 'main',
        priority: i,
        enabled: true
      })
    )
  };
}

async function interruptedRollback() {
  const storage = createMemoryStorageService();
  const old = { vaultRouter: router(100) };
  const proposal = { vaultRouter: router(1) };
  const privacy = { analytics: false, errorReporting: false, debugMode: false };
  const transaction: DeviceLocalVaultRecoveryTransactionV3 = {
    version: 3,
    protocol: DEVICE_LOCAL_VAULT_RECOVERY_PROTOCOL,
    transactionId: 'interrupted',
    phase: 'compensating',
    previousBindings: { version: 1, bindings: { main: { folderId: 'old', folderName: 'Old' } } },
    proposedBindings: { version: 1, bindings: {} },
    cleanupCandidates: ['old'],
    remainingCleanupCandidates: ['old'],
    portable: {
      identityAlgorithm: DEVICE_LOCAL_VAULT_IDENTITY_ALGORITHM,
      preimage: old,
      preimageIdentity: await portableOptionsIdentity(old),
      proposedIdentity: await portableOptionsIdentity(proposal),
      writeRequired: true
    },
    privacy: {
      restoreTarget: privacy,
      forwardTarget: { ...privacy, analytics: true },
      writeRequired: true
    },
    recovery: { outcomeCode: 'OPTIONS_STORAGE_FAILURE', bindingWriteMayHaveOccurred: true }
  };
  await storage.sync.set('options', proposal);
  await storage.local.set(journalKey, structuredClone(transaction));
  await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, transaction.proposedBindings);
  return { storage, old, proposal, transaction, ...journalClient(storage) };
}

function journalClient(storage: ReturnType<typeof createMemoryStorageService>) {
  const removeDirectory = vi.fn(() => Promise.resolve());
  function start() {
    const repo = new ChromeOptionsRepository(storage);
    const commit = createDeviceLocalPrivacyCommitter(storage, repo);
    const observe = commit.observe?.bind(commit);
    const compensate = commit.compensate?.bind(commit);
    if (!observe || !compensate) throw new Error('Missing recovery methods');
    const journalStorage = new DeviceLocalVaultRecoveryStorage(
      storage.local,
      () => repo.readVaultBindings(),
      (snapshot) => repo.writeVaultBindings(snapshot),
      async () => {
        const raw = await repo.readRaw();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('No options');
        return raw;
      }
    );
    const journal = new DeviceLocalVaultCleanupJournal(
      journalStorage,
      new DeviceLocalVaultCleanupExecutor(journalStorage, removeDirectory),
      new DeviceLocalVaultLocalCommitter(journalStorage),
      { observe, compensate }
    );
    const coordinator = createOptionsMutationCoordinator(repo, {
      deviceLocalPrivacyCommitter: commit,
      deviceLocalVaultCleanupJournal: journal
    });
    return { repo, coordinator, compensate, journal };
  }
  return { removeDirectory, start };
}

describe('unfinished legacy vault compensation', () => {
  it('replays the verified previous generation, then permits restart and inline replacement', async () => {
    const { storage, old, proposal, removeDirectory, transaction, start } =
      await interruptedRollback();
    expect(optionsEnvelopeBytes(old)).toBeGreaterThan(8192);
    const { coordinator, repo } = start();
    // A successful compensation reports the interrupted operation as failed.
    await expect(coordinator.initialize()).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    expect(await storage.local.get(journalKey)).toBeUndefined();
    expect(await repo.readVaultBindings()).toEqual(transaction.previousBindings);
    expect(removeDirectory).not.toHaveBeenCalled();
    const expected = await legacyRoutingPages(old.vaultRouter);
    expect(await storage.sync.get('options')).toEqual({ vaultRouter: expected.vaultRouter });
    expect(await storage.sync.getMany(Object.keys(expected.pages))).toEqual(expected.pages);
    const second = start();
    await second.coordinator.initialize();
    expect(await second.repo.readRaw()).toEqual(old);
    await expect(second.coordinator.replace(old)).rejects.toMatchObject({
      code: 'OPTIONS_QUOTA_EXCEEDED'
    });
    expect(await second.repo.readRaw()).toEqual(old);
    const inline = {
      ...proposal,
      vaultRouter: {
        ...proposal.vaultRouter,
        vaults: proposal.vaultRouter.vaults.map((v) => ({
          ...v,
          localFolderId: 'old',
          localFolderName: 'Old'
        }))
      }
    };
    await second.coordinator.replace(inline);
    expect(JSON.stringify(await storage.sync.get('options'))).not.toContain('__zendioVaultRulesV1');
    expect(await storage.sync.get('zendio.vaultRules.v1.0')).toBeNull();
    expect(removeDirectory).not.toHaveBeenCalled();
  });

  it('keeps the journal across a failed batch, retries and verifies the restored data', async () => {
    const { storage, start, old, proposal } = await interruptedRollback();
    const batch = vi.spyOn(storage.sync, 'setMany').mockRejectedValueOnce(new Error('offline'));
    await expect(start().coordinator.initialize()).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    expect(await storage.sync.get('options')).toEqual(proposal);
    expect(await storage.local.get(journalKey)).toMatchObject({ phase: 'compensating' });
    await expect(start().coordinator.initialize()).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    expect(batch).toHaveBeenCalledTimes(2);
    expect(await storage.local.get(journalKey)).toBeUndefined();
    expect(await start().repo.readRaw()).toEqual(old);
    await start().coordinator.initialize();
  });

  it('does not accept a stale or unjournalled compensation request', async () => {
    const { storage, start, proposal, transaction } = await interruptedRollback();
    const { compensate } = start();
    const batch = vi.spyOn(storage.sync, 'setMany');
    const { recovery, ...entry } = transaction;
    expect(recovery?.bindingWriteMayHaveOccurred).toBe(true);
    await storage.local.remove(journalKey);
    await expect(compensate(transaction)).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    await storage.local.set(journalKey, { ...entry, phase: 'prepared' });
    await expect(compensate(transaction)).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    const replacement = { ...transaction, transactionId: 'other' };
    await storage.local.set(journalKey, replacement);
    await expect(compensate(transaction)).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
    expect(await storage.local.get(journalKey)).toEqual(replacement);
    expect(batch).not.toHaveBeenCalled();
    expect(await storage.sync.get('options')).toEqual(proposal);
  });

  it('does not erase corrupt compensation evidence or publish the modified preimage', async () => {
    const { storage, start, proposal, transaction } = await interruptedRollback();
    const corrupt = {
      ...transaction,
      portable: { ...transaction.portable, preimage: { vaultRouter: router(101) } }
    };
    await storage.local.set(journalKey, corrupt);
    await expect(start().coordinator.initialize()).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    expect(await storage.local.get(journalKey)).toEqual(corrupt);
    expect(await storage.sync.get('options')).toEqual(proposal);
  });

  it('rechecks the physical proposal after the first observation', async () => {
    const { storage, start, transaction } = await interruptedRollback();
    const { compensate, repo } = start();
    const proposal = await repo.readRaw();
    const external = { interfaceTheme: 'light' };
    vi.spyOn(repo, 'readRaw').mockImplementationOnce(async () => {
      await storage.sync.set('options', external);
      return proposal;
    });
    await expect(compensate(transaction)).rejects.toMatchObject({ code: 'EXTERNAL_SYNC_CONFLICT' });
    expect(await storage.sync.get('options')).toEqual(external);
    expect(await storage.local.get(journalKey)).toEqual(transaction);
  });

  it.each(['root', 'page', 'journal'])(
    'keeps newer %s bytes during the final journal read',
    async (part) => {
      const { storage, start, transaction, proposal } = await interruptedRollback();
      const read = storage.local.get.bind(storage.local);
      const other = { ...proposal, interfaceTheme: 'dark' };
      const key = 'zendio.vaultRules.v1.0';
      let seen = 0;
      vi.spyOn(storage.local, 'get').mockImplementation(async (k) => {
        if (k === journalKey && ++seen === 2) {
          if (part === 'root') await storage.sync.set('options', other);
          if (part === 'page') await storage.sync.set(key, { generation: 'new' });
          if (part === 'journal')
            await storage.local.set(journalKey, { ...transaction, transactionId: 'another' });
        }
        return read(k);
      });
      const write = vi.spyOn(storage.sync, 'setMany');
      await expect(start().compensate(transaction)).rejects.toMatchObject({
        code: 'EXTERNAL_SYNC_CONFLICT'
      });
      expect(write).not.toHaveBeenCalled();
      expect(await storage.sync.get('options')).toEqual(part === 'root' ? other : proposal);
      expect(await storage.sync.get(key)).toEqual(
        part === 'page' ? { generation: 'new' } : undefined
      );
      expect(await storage.local.get(journalKey)).toMatchObject({ phase: 'compensating' });
    }
  );

  it('preserves the competing physical version and transaction when a write is already dispatched', async () => {
    const { storage, start, transaction, proposal } = await interruptedRollback();
    const other = { ...proposal, interfaceTheme: 'dark' };
    const set = storage.sync.setMany.bind(storage.sync);
    vi.spyOn(storage.sync, 'watchAll').mockImplementation((listener) => {
      vi.spyOn(storage.sync, 'setMany').mockImplementationOnce(async (batch) => {
        await storage.sync.set('options', other);
        await set(batch);
        listener({ options: { oldValue: other, newValue: batch.options } });
      });
      return () => {};
    });
    await expect(start().compensate(transaction)).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    expect(await storage.local.get(journalKey)).toEqual(transaction);
    expect(await storage.local.get('zendio.conflictingRoutingSnapshot.v1')).toMatchObject({
      transaction,
      incoming: { options: other }
    });
    const retry = vi.spyOn(storage.sync, 'setMany');
    retry.mockClear();
    await expect(start().coordinator.initialize()).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    expect(retry).not.toHaveBeenCalled();
    expect(await storage.local.get('zendio.conflictingRoutingSnapshot.v1')).toMatchObject({
      transaction,
      incoming: { options: other }
    });
  });
  it('rejects inline rollback on a changed proposal, preserves third bytes across restart and never rewrites them', async () => {
    const { storage, start, transaction, proposal } = await interruptedRollback();
    const preimage = { vaultRouter: router(3) };
    const entry = {
      ...transaction,
      portable: {
        ...transaction.portable,
        preimage,
        preimageIdentity: await portableOptionsIdentity(preimage)
      }
    };
    await storage.local.set(journalKey, entry);
    const external = { ...proposal, interfaceTheme: 'dark' };
    const read = storage.local.get.bind(storage.local);
    let seen = 0;
    vi.spyOn(storage.local, 'get').mockImplementation(async (k) => {
      const result = await read(k);
      if (k === journalKey && ++seen === 2) await storage.sync.set('options', external);
      return result;
    });
    await expect(start().compensate(entry)).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    expect(await storage.sync.get('options')).toEqual(external);
    expect(await storage.local.get(journalKey)).toEqual(entry);
    expect(await storage.local.get('zendio.conflictingRoutingSnapshot.v1')).toMatchObject({
      transaction: entry,
      incoming: { options: external }
    });
    await expect(start().coordinator.initialize()).rejects.toMatchObject({
      code: 'EXTERNAL_SYNC_CONFLICT'
    });
    expect(await storage.sync.get('options')).toEqual(external);
    expect(await storage.local.get('zendio.conflictingRoutingSnapshot.v1')).toMatchObject({
      transaction: entry
    });
  });

  it('never auto-migrates a compensating journal preimage', async () => {
    const { start } = await interruptedRollback();
    const view = await start().repo.readDecoded();
    expect(view.automaticWritebackIsLossless).toBe(false);
  });

  it('finishes compensation after losing a batch acknowledgement without replaying twice', async () => {
    const { storage, start, old } = await interruptedRollback();
    const write = storage.sync.setMany.bind(storage.sync);
    const batch = vi.spyOn(storage.sync, 'setMany').mockImplementationOnce(async (data) => {
      await write(data);
      throw new Error('reply lost');
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(start().coordinator.initialize()).rejects.toMatchObject({
        code: 'OPTIONS_STORAGE_FAILURE'
      });
      expect(await start().repo.readRaw()).toEqual(old);
    }
    expect(batch).toHaveBeenCalledOnce();
    expect(await storage.local.get(journalKey)).toBeUndefined();
    await start().coordinator.initialize();
  });

  it('cannot create a new compensation record to bypass the inline limit', async () => {
    const { storage, old, proposal, start, transaction } = await interruptedRollback();
    await storage.local.remove(journalKey);
    const { journal } = start();
    await expect(
      journal.prepare({
        transactionId: 'fresh',
        previousBindings: transaction.previousBindings,
        proposedBindings: transaction.proposedBindings,
        portablePreimage: old,
        portableProposal: proposal,
        writeRequired: true,
        privacyRestoreTarget: transaction.privacy.restoreTarget,
        privacyForwardTarget: transaction.privacy.forwardTarget,
        privacyWriteRequired: true
      })
    ).rejects.toMatchObject({ code: 'OPTIONS_QUOTA_EXCEEDED' });
    expect(await storage.local.get(journalKey)).toBeUndefined();
  });
});

describe('shrinking an existing paged router', () => {
  async function seed(orphan: boolean, mirror: boolean) {
    const storage = createMemoryStorageService();
    const legacy = router(100);
    const { vaultRouter, pages } = await legacyRoutingPages(legacy);
    const privacyPreferences = { analytics: false, errorReporting: false, debugMode: false };
    const root = { vaultRouter, ...(mirror ? { privacyPreferences } : {}) };
    const previous = {
      version: 1,
      bindings: { obsolete: { folderId: 'old', folderName: 'Old' } }
    };
    await storage.sync.setMany({ options: root, ...pages });
    if (orphan) await storage.local.set(DEVICE_LOCAL_VAULT_BINDINGS_KEY, previous);
    expect(optionsEnvelopeBytes({ vaultRouter: legacy })).toBeGreaterThan(8192);
    return { storage, root, pages, previous, ...journalClient(storage) };
  }

  it.each([
    { orphan: true, mirror: false, mode: 'patch' },
    { orphan: false, mirror: true, mode: 'patch' },
    { orphan: true, mirror: true, mode: 'replace' }
  ])(
    'defers migration for orphan=$orphan mirror=$mirror until $mode',
    async ({ orphan, mirror, mode }) => {
      const { storage, root, pages, previous, start, removeDirectory } = await seed(orphan, mirror);
      const { coordinator, repo, journal } = start();
      const prepare = vi.spyOn(journal, 'prepare');
      await storage.local.set(DEVICE_LOCAL_PRIVACY_CONSENT_KEY, {
        analytics: true,
        errorReporting: false,
        version: '1.0',
        timestamp: 1
      });
      await coordinator.initialize();
      const boot = await coordinator.migrate();
      expect(boot.snapshot.vaultRouter?.vaults[0]?.rules).toHaveLength(100);
      expect(boot.snapshot.privacyPreferences.analytics).toBe(true);
      expect(await storage.sync.get('options')).toEqual(root);
      expect(await storage.sync.getMany(Object.keys(pages))).toEqual(pages);
      if (orphan) expect(await repo.readVaultBindings()).toEqual(previous);
      expect(removeDirectory).not.toHaveBeenCalled();

      const vaultRouter = router(1);
      if (mode === 'patch')
        await coordinator.patch([{ path: ['vaultRouter'], value: vaultRouter }]);
      else await coordinator.replace({ vaultRouter });
      expect(prepare).not.toHaveBeenCalled();
      expect(await storage.local.get(journalKey)).toBeUndefined();
      expect(await storage.sync.get('options')).not.toHaveProperty('privacyPreferences');
      expect(await storage.sync.get('zendio.vaultRules.v1.0')).toBeNull();
      expect((await repo.get()).vaultRouter?.vaults[0]?.rules).toHaveLength(1);
      const restart = start();
      await restart.coordinator.initialize();
      expect(await restart.repo.readVaultBindings()).toEqual({ version: 1, bindings: {} });
      expect((await restart.repo.get()).privacyPreferences.analytics).toBe(true);
      expect((await restart.repo.get()).vaultRouter?.vaults[0]?.rules).toHaveLength(1);
      expect(removeDirectory).toHaveBeenCalledTimes(orphan ? 1 : 0);
    }
  );

  it('preserves the active folder and only cleans up the obsolete one on a warm profile', async () => {
    const { storage, root, pages, previous, start, removeDirectory } = await seed(false, false);
    const { repo, coordinator } = start();
    await storage.sync.set('options', { vaultRouter: router(1) });
    await coordinator.initialize();
    const current = await repo.get();
    const vault = current.vaultRouter?.vaults[0];
    if (!vault) throw new Error('Missing main vault');
    vault.localFolderId = 'current';
    vault.localFolderName = 'Current';
    const active = captureDeviceLocalVaultBindings(current, 'vaultRouter');
    await repo.writeVaultBindings({
      version: 1,
      bindings: { ...active.bindings, ...previous.bindings }
    });
    await storage.sync.setMany({ options: root, ...pages });
    const loaded = (await repo.get()).vaultRouter;
    if (!loaded) throw new Error('Missing router');
    expect(loaded.vaults[0]?.localFolderId).toBe('current');
    const target = { ...loaded, vaults: loaded.vaults.map((entry) => ({ ...entry, rules: [] })) };
    await coordinator.patch([{ path: ['vaultRouter'], value: target }]);
    expect(removeDirectory).not.toHaveBeenCalled();
    expect(await storage.sync.get('zendio.vaultRules.v1.0')).toBeNull();
    await coordinator.migrate();
    expect(await repo.readVaultBindings()).toEqual(active);
    expect(removeDirectory).toHaveBeenCalledOnce();
    expect(removeDirectory).toHaveBeenCalledWith('old');
  });

  it('keeps orphan references when shrinking fails, rejects a new binding and permits retry', async () => {
    const { storage, root, pages, previous, start, removeDirectory } = await seed(true, false);
    const { coordinator, repo } = start();
    await coordinator.initialize();
    const target = router(1);
    const withFolder = {
      ...target,
      vaults: target.vaults.map((v) => ({ ...v, localFolderId: 'other', localFolderName: 'New' }))
    };
    await expect(coordinator.replace({ vaultRouter: withFolder })).rejects.toMatchObject({
      code: 'OPTIONS_QUOTA_EXCEEDED'
    });
    vi.spyOn(storage.sync, 'setMany').mockRejectedValueOnce(new Error('write failed'));
    await expect(coordinator.replace({ vaultRouter: target })).rejects.toMatchObject({
      code: 'OPTIONS_STORAGE_FAILURE'
    });
    expect(await storage.local.get(journalKey)).toBeUndefined();
    expect(await storage.sync.get('options')).toEqual(root);
    expect(await storage.sync.getMany(Object.keys(pages))).toEqual(pages);
    expect(await repo.readVaultBindings()).toEqual(previous);
    expect(removeDirectory).not.toHaveBeenCalled();
    await start().coordinator.replace({ vaultRouter: target });
    expect((await repo.get()).vaultRouter?.vaults[0]?.rules).toHaveLength(1);
  });
});
