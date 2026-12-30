import type { StorageAreaService, StorageService } from '../../platform/interfaces/storage';
import { sha256Hex } from '../sessionDrafts/pageIdentity';
import { OptionsMutationError } from '../types/optionsMutationMessages';
import type {
  PlainStructuredObject as Item,
  PlainStructuredValue as Value
} from './losslessObjectBoundaryTypes';
import {
  decodeRoutingStorage,
  pagedRouter,
  IncompleteRoutingError,
  SyncedOptionsStorage
} from './routingStorage';

import {
  DEVICE_LOCAL_VAULT_BINDINGS_KEY,
  FOLDER_REVIEW_KEY
} from './deviceLocalVaultRecoverySchema';
import { copyKeys, ROUTING_CONFLICT_KEY, type CopyKey } from '../types/routingReview';
export * from '../types/routingReview';
export const record = (value: Value | undefined): value is Item =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function olderCopies(copy: Item) {
  const older = copy.olderCopies ?? [];
  if (!Array.isArray(older) || !older.every(record))
    throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  return older;
}

export function versions(head: Item | undefined): Item[] {
  if (!head) return [];
  const { olderCopies: history, ...latest } = head;
  return history ? [latest, ...olderCopies(head).slice().reverse()] : [latest];
}

export function packVersions(entries: Item[]) {
  const [head, ...older] = entries;
  return older.length ? { ...head, olderCopies: older.reverse() } : head;
}

// Keep the original v1 head readable by interrupted recovery owners. Never
// overwrite an unresolved version. Only the mutation FIFO changes these keys.
export async function archiveRoutingCopy(
  local: StorageAreaService,
  key: CopyKey,
  value: object,
  expectedHead?: string
) {
  const head = await local.get<Item>(key);
  if (expectedHead && expectedHead !== copyIdentity(head))
    throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
  const previous = versions(head);
  const identity = copyIdentity(value);
  // Preserve collision order and transaction evidence. For a passive
  // preimage an identical existing version already provides a rollback.
  const candidates = key === ROUTING_CONFLICT_KEY ? previous.slice(0, 1) : previous;
  if (head && candidates.some((v) => copyIdentity(v) === identity)) return head;
  const next = packVersions([value as Item, ...previous]);
  if (!next) throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  await local.set(key, next);
  if (copyIdentity(next) !== copyIdentity(await local.get(key)))
    throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  return next;
}

export function copyIdentity(value: unknown) {
  return sha256Hex(
    JSON.stringify(value, (_, entry: unknown) =>
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : entry
    ) ?? ''
  );
}

export const REVIEWED_ROUTING_KEY = 'zendio.routingReviewed.v1';
// An ordinary theme edit should not reopen an already handled recovery.
// A different archive or a different legacy generation needs a new decision.
export function reviewIdentity(current: Item, copies: Partial<Record<CopyKey, Item | undefined>>) {
  return copyIdentity([
    pagedRouter(current.options) ? current : null,
    ...copyKeys.map((k) => copies[k])
  ]);
}
export const reviewDeviceKeys = [DEVICE_LOCAL_VAULT_BINDINGS_KEY, FOLDER_REVIEW_KEY] as const;
export async function readRoutingReview(storage: StorageService) {
  const local = await storage.local.getMany<Item>([...copyKeys, ...reviewDeviceKeys]);
  const {
    [DEVICE_LOCAL_VAULT_BINDINGS_KEY]: bindings,
    [FOLDER_REVIEW_KEY]: review,
    ...copies
  } = local;
  const device = { bindings, review: Boolean(review) };
  const deviceIdentity = copyIdentity(reviewDeviceKeys.map((k) => local[k]));
  const current = await new SyncedOptionsStorage(storage.sync).pageSnapshot();
  return {
    copies,
    current,
    device,
    deviceIdentity,
    expected: copyIdentity([current, deviceIdentity, ...copyKeys.map((key) => copies[key])])
  };
}

export function copySnapshot(copy: Item, key: CopyKey): Item {
  if (key === ROUTING_CONFLICT_KEY) return record(copy.incoming) ? copy.incoming : {};
  const snapshot = { ...copy };
  delete snapshot.previousBindings;
  delete snapshot.snapshotId;
  delete snapshot.olderCopies;
  return snapshot;
}

export async function readableRouting(snapshot: Item) {
  try {
    const value = await decodeRoutingStorage(snapshot.options, snapshot);
    return record(value) ? value : null;
  } catch (error) {
    if (error instanceof IncompleteRoutingError) return null;
    throw error;
  }
}
