import { validatedBackup } from '../../shared/config/routingSelection';
import { publishRoutingRecovery } from '../../shared/config/publishRoutingRecovery';
import type { StorageService } from '../../platform/interfaces/storage';
import {
  OptionsMutationError,
  type OptionsMutationCommand
} from '../../shared/types/optionsMutationMessages';
import { decodeStoredOptions } from '../../shared/config/storedOptionsCodec';
import { plainStructuredDataEqual } from '../../shared/config/losslessObjectBoundary';
import type {
  PlainStructuredObject,
  PlainStructuredValue
} from '../../shared/config/losslessObjectBoundaryTypes';
import {
  DEVICE_LOCAL_VAULT_BINDINGS_KEY,
  FOLDER_REVIEW_KEY,
  normalizeDeviceLocalVaultBindingSnapshot,
  reconcileDeviceLocalVaultBindings,
  optionsValuesEqual
} from '../../shared/config/deviceLocalVaultBindings';
import { DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY } from '../../shared/config/deviceLocalVaultRecoveryTransaction';
import {
  DEVICE_LOCAL_PRIVACY_TRANSACTION_KEY,
  DeviceLocalPrivacyStore
} from '../../shared/config/deviceLocalPrivacy';
import { isRulePage, SyncedOptionsStorage } from '../../shared/config/routingStorage';

import { RECOVERY_KEY, archiveRoutingCopy, copyIdentity } from '../../shared/config/routingCopies';

const record = (value: PlainStructuredValue | undefined): value is PlainStructuredObject =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function vaultRows(raw: PlainStructuredValue | undefined) {
  if (!record(raw) || !record(raw.vaultRouter) || !Array.isArray(raw.vaultRouter.vaults)) return [];
  return raw.vaultRouter.vaults.filter(record);
}

// IDs (notably "default") may be reused across installations. Only keep
// a binding active if exactly one row on each side describes the same target.
function retainedBindings(
  old: PlainStructuredValue | undefined,
  next: PlainStructuredObject,
  stored: PlainStructuredValue | undefined
) {
  const bindings = { ...normalizeDeviceLocalVaultBindingSnapshot(stored).bindings };
  const from = vaultRows(old);
  const to = vaultRows(next);
  for (const id of Object.keys(bindings)) {
    const source = from.filter((row) => row.id === id);
    const target = to.filter((row) => row.id === id);
    const same =
      source.length === 1 &&
      target.length === 1 &&
      source[0]?.enabled !== false &&
      target[0]?.enabled !== false &&
      ['name', 'vault', 'httpsUrl', 'httpUrl', 'apiKey'].every(
        (field) =>
          typeof source[0]?.[field] === 'string' && source[0]?.[field] === target[0]?.[field]
      );
    if (!same) delete bindings[id];
  }
  return reconcileDeviceLocalVaultBindings(
    decodeStoredOptions(next).runtime,
    normalizeDeviceLocalVaultBindingSnapshot({ version: 1, bindings })
  );
}

export function publishInlineBackup(
  storage: StorageService,
  sync: SyncedOptionsStorage,
  before: PlainStructuredObject,
  raw: PlainStructuredObject,
  expected: string,
  verify: () => Promise<void>,
  reviewedKeys?: readonly string[]
) {
  return publishRoutingRecovery(
    storage,
    sync,
    before,
    {
      options: raw,
      ...Object.fromEntries(
        Object.keys(before)
          .filter((key) => isRulePage(key) && before[key] != null)
          .map((key) => [key, null])
      )
    },
    { snapshotId: expected },
    verify,
    undefined,
    reviewedKeys
  );
}

// Run only for an explicit recovery, inside the existing mutation FIFO.
export async function restoreRoutingBackup(
  storage: StorageService,
  backup: Extract<OptionsMutationCommand, { kind: 'replace' }>['replacement'],
  quota: number,
  expected: string
) {
  const raw = validatedBackup(backup, quota, true);
  const sync = new SyncedOptionsStorage(storage.sync);
  const before = await sync.damagedSnapshot(expected);
  const local = storage.local;
  const pending = await local.getMany([
    DEVICE_LOCAL_PRIVACY_TRANSACTION_KEY,
    DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY
  ]);
  if (Object.values(pending).some((value) => value != null))
    throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  const privacy = (await new DeviceLocalPrivacyStore(local).read(null)).preferences;

  const bindingKey = DEVICE_LOCAL_VAULT_BINDINGS_KEY;
  const previous = await local.get<PlainStructuredValue>(bindingKey);
  const restoredBindings = retainedBindings(before.options, raw, previous);
  const matchesRetained = (value: PlainStructuredValue | undefined) => {
    const check = plainStructuredDataEqual(restoredBindings, value);
    return check.ok && check.equal;
  };
  const detached = previous !== undefined && !matchesRetained(previous);

  // Preserve the original handle references, including after an interrupted
  // attempt. Never run ordinary import cleanup on an unrelated backup.
  const saved = await local.get<PlainStructuredObject>(RECOVERY_KEY);
  let savedCopy = saved;
  if (saved?.snapshotId === expected) {
    const archived = { ...saved };
    delete archived.previousBindings;
    delete archived.snapshotId;
    delete archived.olderCopies;
    if (!optionsValuesEqual(archived, before))
      throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  } else {
    const archive = {
      ...before,
      snapshotId: expected,
      ...(previous !== undefined ? { previousBindings: previous } : {})
    };
    savedCopy = await archiveRoutingCopy(local, RECOVERY_KEY, archive, copyIdentity(saved));
  }
  await sync.damagedSnapshot(expected);
  if (!optionsValuesEqual(previous, await local.get<PlainStructuredValue>(bindingKey)))
    throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');

  // Remove stale authorizations before publishing the restored router. A
  // crash must never make the new vault writable through the old handle.
  try {
    if (detached) {
      await local.set(FOLDER_REVIEW_KEY, true);
      await local.set(bindingKey, restoredBindings);
      if (!matchesRetained(await local.get<PlainStructuredValue>(bindingKey)))
        throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
    }
    await publishInlineBackup(storage, sync, before, raw, expected, async () => {
      await sync.damagedSnapshot(expected);
      if (
        !optionsValuesEqual(savedCopy, await local.get<PlainStructuredObject>(RECOVERY_KEY)) ||
        (detached && !matchesRetained(await local.get<PlainStructuredValue>(bindingKey)))
      )
        throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
    });
  } catch (error) {
    // A failed acknowledgement may follow a successful sync write. Only
    // reattach if the exact original damaged state is still present.
    if (detached && (await sync.damagedSnapshot(expected).catch(() => null))) {
      if (matchesRetained(await local.get<PlainStructuredValue>(bindingKey)))
        await local.set(bindingKey, previous);
    }
    throw error;
  }
  return { raw, privacy, didWrite: true, restoredBindings };
}

export async function migrateRoutingPages(
  storage: StorageService,
  pages: PlainStructuredObject,
  next: PlainStructuredObject
) {
  const saved = await archiveRoutingCopy(storage.local, RECOVERY_KEY, pages);
  await publishInlineBackup(
    storage,
    new SyncedOptionsStorage(storage.sync),
    pages,
    next,
    copyIdentity(pages),
    async () => {
      if (copyIdentity(await storage.local.get(RECOVERY_KEY)) !== copyIdentity(saved))
        throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
    }
  );
}
