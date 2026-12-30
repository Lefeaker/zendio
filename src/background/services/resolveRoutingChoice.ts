import type { StorageService } from '../../platform/interfaces/storage';
import { OptionsMutationError } from '../../shared/types/optionsMutationMessages';
import type { PlainStructuredObject as Item } from '../../shared/config/losslessObjectBoundaryTypes';
import { DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY } from '../../shared/config/deviceLocalVaultRecoveryTransaction';
import { DEVICE_LOCAL_PRIVACY_TRANSACTION_KEY } from '../../shared/config/deviceLocalPrivacy';
import { selectedRouting } from '../../shared/config/routingOrder';
import {
  archiveRoutingCopy,
  copyIdentity,
  copyKeys,
  copySnapshot,
  versions,
  packVersions,
  readRoutingReview,
  reviewDeviceKeys,
  readableRouting,
  RECOVERY_KEY,
  reviewIdentity,
  REVIEWED_ROUTING_KEY,
  type RoutingChoice
} from '../../shared/config/routingCopies';
import { pagedRouter, SyncedOptionsStorage, isRulePage } from '../../shared/config/routingStorage';
import { validatedBackup } from '../../shared/config/routingSelection';
import { publishInlineBackup } from './restoreRoutingBackup';

const protectedKeys = [
  DEVICE_LOCAL_PRIVACY_TRANSACTION_KEY,
  DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY,
  ...reviewDeviceKeys
];

// This command carries only a digest and the user's decision. Resolve the
// bytes in the background, under the same FIFO as journal recovery.
export async function resolveRoutingChoice(
  storage: StorageService,
  choice: RoutingChoice,
  quota: number
) {
  const { local } = storage;
  const conflict = new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
  const { key, action, expected } = choice;
  const view = await readRoutingReview(storage);
  if (view.expected !== expected) throw conflict;
  const copies = versions(view.copies[key]);
  const index = choice.index ?? 0;
  const copy = copies[index];
  const current = await readableRouting(view.current);
  if (
    !['retain', 'delete', 'migrate', 'restore'].includes(action) ||
    (choice.positions !== undefined && action !== 'migrate' && action !== 'restore')
  )
    throw new OptionsMutationError('INVALID_OPTIONS_MUTATION');
  if (!current || (!copy && (action === 'delete' || action === 'restore'))) throw conflict;
  const protectedState = await local.getMany(protectedKeys);
  if (copyIdentity(reviewDeviceKeys.map((k) => protectedState[k])) !== view.deviceIdentity)
    throw conflict;
  if (
    protectedState[DEVICE_LOCAL_PRIVACY_TRANSACTION_KEY] != null ||
    protectedState[DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY] != null
  )
    throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  const verify = async () => {
    const state = await local.getMany([...protectedKeys, ...copyKeys]);
    if (
      protectedKeys.some((k) => copyIdentity(state[k]) !== copyIdentity(protectedState[k])) ||
      copyKeys.some((k) => copyIdentity(state[k]) !== copyIdentity(view.copies[k]))
    )
      throw conflict;
  };
  const acknowledge = async (snapshot: Item) => {
    const receipt = reviewIdentity(snapshot, view.copies);
    await local.set(REVIEWED_ROUTING_KEY, receipt);
    if ((await local.get(REVIEWED_ROUTING_KEY)) !== receipt) throw conflict;
  };
  if (action === 'retain' || action === 'delete') {
    if (
      action === 'delete' &&
      (await local.get(REVIEWED_ROUTING_KEY)) !== reviewIdentity(view.current, view.copies)
    )
      throw conflict;
    // The local FIFO owns the copy keys. Monitor the sync area during
    // the last local read as another device can still change the choice.
    let changed = false;
    const stop = storage.sync.watchAll((changes) => {
      if ('options' in changes || Object.keys(changes).some(isRulePage)) changed = true;
    });
    try {
      if ((await readRoutingReview(storage)).expected !== expected) throw conflict;
      await verify();
      if (changed) throw conflict;
      if (action === 'retain') return await acknowledge(view.current);
      copies.splice(index, 1);
      const next = packVersions(copies);
      if (next) await local.set(key, next);
      else await local.remove(key);
      if (copyIdentity(await local.get(key)) !== copyIdentity(next)) throw conflict;
      if (next) view.copies[key] = next;
      else delete view.copies[key];
      await acknowledge(view.current);
    } finally {
      stop();
    }
    return;
  }
  const fromCopy = action === 'restore';
  if (!fromCopy && !pagedRouter(view.current.options)) throw conflict;
  const source = fromCopy && copy ? await readableRouting(copySnapshot(copy, key)) : current;
  if (!source) throw new OptionsMutationError('OPTIONS_REPLACEMENT_REJECTED');
  const raw = validatedBackup(
    choice.positions !== undefined ? selectedRouting(source, choice.positions).value : source,
    quota
  );
  // Keep the original bytes until a separate reviewed deletion. Restoring a
  // sync snapshot never imports a directory grant or a device consent.
  await verify();
  if ((await readRoutingReview(storage)).expected !== expected) throw conflict;
  view.copies[RECOVERY_KEY] = await archiveRoutingCopy(
    local,
    RECOVERY_KEY,
    view.current,
    copyIdentity(view.copies[RECOVERY_KEY])
  );
  await publishInlineBackup(
    storage,
    new SyncedOptionsStorage(storage.sync),
    view.current,
    raw,
    expected,
    verify,
    [...protectedKeys, ...copyKeys]
  );
  await acknowledge({ options: raw });
}
