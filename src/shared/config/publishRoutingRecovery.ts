import type { StorageService } from '../../platform/interfaces/storage';
import { OptionsMutationError } from '../types/optionsMutationMessages';
import { plainStructuredDataEqual, snapshotPlainStructuredData } from './losslessObjectBoundary';
import type {
  PlainStructuredObject as Item,
  PlainStructuredValue as Value
} from './losslessObjectBoundaryTypes';
import { isRulePage, SyncedOptionsStorage } from './routingStorage';

import { archiveRoutingCopy, ROUTING_CONFLICT_KEY } from './routingCopies';
export { ROUTING_CONFLICT_KEY };

function equal(left: Value | undefined, right: Value | undefined) {
  if (left === undefined || right === undefined) return left === right;
  const check = plainStructuredDataEqual(left, right);
  return check.ok && check.equal;
}

// Shared by backup import and journal compensation. Browser sync has no CAS.
// Keep the last read, synchronous full comparison and native write together.
// A third value observed during dispatch must outlive the failed operation.
export async function publishRoutingRecovery(
  storage: StorageService,
  sync: SyncedOptionsStorage,
  before: Item,
  batch: Item,
  evidence: object,
  verify: () => Promise<void>,
  journalKey?: string,
  reviewedKeys?: readonly string[]
) {
  const conflict = new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
  let writing = false,
    changed = false;
  const incoming = { ...before };
  const stop = storage.sync.watchAll((changes) => {
    for (const [key, change] of Object.entries(changes)) {
      if (key !== 'options' && !isRulePage(key)) continue;
      const old = snapshotPlainStructuredData(change.oldValue);
      const next = snapshotPlainStructuredData(change.newValue);
      if (old.ok && next.ok && equal(old.value, next.value)) continue;
      const own = writing && next.ok && equal(next.value, batch[key]);
      if (
        own &&
        (old.ok
          ? equal(old.value, before[key])
          : change.oldValue === undefined && before[key] === undefined)
      )
        continue;
      changed = true;
      const observed = own ? old : next;
      if (observed.ok) incoming[key] = observed.value;
      else delete incoming[key];
    }
  });
  let changedLocally = false;
  let stopReview: (() => void) | undefined;
  let stopJournal: (() => void) | undefined;
  try {
    if (journalKey)
      stopJournal = storage.local.watchKey(journalKey, (_, change) => {
        const old = snapshotPlainStructuredData(change.oldValue);
        const next = snapshotPlainStructuredData(change.newValue);
        if (!old.ok || !next.ok || !equal(old.value, next.value)) changed = true;
      });
    if (reviewedKeys)
      stopReview = storage.local.watchAll((changes) => {
        for (const key of reviewedKeys) {
          const change = changes[key];
          if (!change) continue;
          const old = snapshotPlainStructuredData(change.oldValue);
          const next = snapshotPlainStructuredData(change.newValue);
          if (!old.ok || !next.ok || !equal(old.value, next.value)) changedLocally = true;
        }
      });
    await verify();
    const current = await sync.pageSnapshot();
    if (changedLocally) throw conflict;
    if (changed || !equal(current, before)) {
      if (journalKey)
        await archiveRoutingCopy(storage.local, ROUTING_CONFLICT_KEY, {
          ...evidence,
          incoming: changed ? incoming : current
        });
      throw conflict;
    }
    let failed = false;
    writing = true;
    try {
      if (Object.keys(batch).length === 1) await storage.sync.set('options', batch.options);
      else await storage.sync.setMany(batch);
    } catch {
      failed = true;
    }
    const after = await sync.pageSnapshot();
    if (!equal(after, { ...before, ...batch })) {
      if (!equal(after, before)) {
        if (!changed) Object.assign(incoming, after);
        changed = true;
      } else if (!changed) throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
    }
    if (changed || changedLocally) throw conflict;
    if (failed) throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  } finally {
    stop();
    stopJournal?.();
    stopReview?.();
    if (writing && changed)
      await archiveRoutingCopy(storage.local, ROUTING_CONFLICT_KEY, { ...evidence, incoming });
  }
}

export async function restoreMirror(storage: StorageService, proposal: Item, privacy: Value) {
  const sync = new SyncedOptionsStorage(storage.sync);
  const before = await sync.pageSnapshot();
  const options = { ...proposal, privacyPreferences: structuredClone(privacy) };
  await publishRoutingRecovery(
    storage,
    sync,
    before,
    { options },
    { reason: 'privacy-rollback' },
    () => {
      if (!equal(before.options, proposal))
        throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
      return Promise.resolve();
    }
  );
}
