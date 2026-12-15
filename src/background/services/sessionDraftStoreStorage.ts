import type * as Storage from '../../platform/interfaces/storage';
import * as Draft from '../../shared/sessionDrafts';
import {
  addSessionDraftMutationReceipt,
  createSessionDraftMutationReceipt,
  createSessionDraftPendingRemovals,
  createSessionDraftValueDigest,
  pruneSessionDraftMutationReceipts
} from './sessionDraftStoreReceipts';
import type * as Mutation from './sessionDraftStoreMutations';
import {
  quarantine,
  classify,
  tombstoneWrites,
  loadExact,
  type SessionDraftStorageSnapshot
} from './sessionDraftStorageRecords';
type StoredValue = Draft.SessionDraftStoredValue;
type StorageArea = Storage.EnumerableStorageAreaService;
const result = <const Result>(value: Result): Result => value;
export type {
  SessionDraftStoredRecord,
  SessionDraftStorageSnapshot
} from './sessionDraftStorageRecords';
export function createSessionDraftStoreStorage(area: StorageArea, now: () => number = Date.now) {
  // The index omits legacy cleanup obligations. Only narrow reads after a full
  // check in this worker, while the same single-writer index remains current.
  let verifiedIndex: string | undefined;
  async function drain(index: Draft.SessionDraftIndex, removals = index.pendingRemovals) {
    if (removals.length === 0) return index;
    const removed = new Set(removals.map((pending) => pending.key));
    await area.setMany(tombstoneWrites(index, removals));
    await area.remove([...removed]);
    const drained = {
      ...index,
      pendingRemovals: index.pendingRemovals.filter((pending) => !removed.has(pending.key))
    };
    await area.setMany({ [Draft.SESSION_DRAFT_INDEX_KEY]: drained });
    return drained;
  }
  async function hydrate(index: Draft.SessionDraftIndex, keys: string[]) {
    const raw = await area.getMany<StoredValue>(keys);
    const values = keys.map((key): [string, StoredValue] => [key, raw[key]]);
    const found = classify(values);
    const base = {
      ...index,
      receipts: pruneSessionDraftMutationReceipts([...index.receipts, ...found.receipts], now())
    };
    const repaired = Draft.repairSessionDraftIndex(base, found, now());
    repaired.index = await drain(repaired.index, found.pending);
    return repaired;
  }
  async function rebuild(rawIndex: StoredValue): Promise<SessionDraftStorageSnapshot> {
    const all = await area.getAll();
    const values = Object.entries(all).map(([key, value]): [string, StoredValue] => [
      key,
      Draft.normalizeSessionDraftStoredValue(value)
    ]);
    const found = classify(values);
    const base = Draft.createSessionDraftIndex();
    base.receipts = pruneSessionDraftMutationReceipts(found.receipts, now());
    const repaired = Draft.repairSessionDraftIndex(base, found, now());
    const legacyOnly =
      repaired.records.length > 0 &&
      repaired.records.every(
        ({ record }) => record.schemaVersion === Draft.SESSION_DRAFT_LEGACY_SCHEMA_VERSION
      );
    const clean =
      repaired.invalidRemovedKeys.length === 0 && repaired.index.pendingRemovals.length === 0;
    if (rawIndex === undefined && legacyOnly && clean) return repaired;
    const writes: Storage.StorageValueMap = { [Draft.SESSION_DRAFT_INDEX_KEY]: repaired.index };
    if (rawIndex !== undefined)
      writes[Draft.SESSION_DRAFT_QUARANTINE_KEY] = quarantine(rawIndex, now());
    await area.setMany(writes);
    repaired.index = await drain(repaired.index, found.pending);
    return repaired;
  }
  return {
    async readLegacyValue(key: string): Promise<StoredValue> {
      return Draft.normalizeSessionDraftStoredValue(await area.get<StoredValue>(key));
    },
    async removeLegacyValue(key: string): Promise<boolean> {
      try {
        await area.remove([key]);
        return (await area.get<StoredValue>(key)) === undefined;
      } catch {
        return false;
      }
    },
    async verifyMigrationCommit(key: string, expected: Draft.SessionDraftLegacyCleanupObligation) {
      try {
        const values = await area.getMany<StoredValue>([Draft.SESSION_DRAFT_INDEX_KEY, key]);
        const index = Draft.SessionDraftIndexSchema.safeParse(
          values[Draft.SESSION_DRAFT_INDEX_KEY]
        );
        const envelope = Draft.SessionDraftEnvelopeSchema.safeParse(values[key]);
        if (!index.success || !envelope.success) return false;
        const entry = index.data.entries.find((candidate) => candidate.key === key);
        return (
          JSON.stringify(envelope.data.legacyCleanup) === JSON.stringify(expected) &&
          JSON.stringify(entry) ===
            JSON.stringify(Draft.createSessionDraftIndexEntry(key, envelope.data))
        );
      } catch {
        return false;
      }
    },
    async load(exactKey?: string) {
      try {
        const rawIndex = await area.get<StoredValue>(Draft.SESSION_DRAFT_INDEX_KEY);
        const normalized = Draft.decodeSessionDraftStoredIndex(rawIndex);
        const previous = verifiedIndex;
        verifiedIndex = undefined;
        if (!normalized) return result({ ok: true, snapshot: await rebuild(rawIndex) });
        // Browser storage may reorder object properties. Schema parsing keeps
        // object order stable while preserving the order of indexed entries.
        const parsed = Draft.SessionDraftIndexSchema.safeParse(rawIndex);
        const fingerprint = parsed.success ? JSON.stringify(parsed.data) : undefined;
        if (exactKey && fingerprint !== undefined && previous === fingerprint) {
          const snapshot = await loadExact(area, now, normalized.index, exactKey);
          if (snapshot) {
            verifiedIndex = previous;
            return result({ ok: true, snapshot });
          }
        }
        const snapshot = await hydrate(normalized.index, normalized.keys);
        if (
          !normalized.readOnly &&
          normalized.index.pendingRemovals.length === 0 &&
          snapshot.invalidRemovedCount === 0 &&
          snapshot.records.every(
            ({ record }) => record.schemaVersion === 2 && !record.legacyCleanup
          ) &&
          fingerprint === JSON.stringify(snapshot.index)
        )
          verifiedIndex = fingerprint;
        return result({ ok: true, snapshot });
      } catch {
        return result({ ok: false, code: 'INDEX_RECOVERY_FAILED' });
      }
    },
    async commit(input: Mutation.SessionDraftStorageCommit) {
      try {
        const requested = [...(input.removals ?? []), ...input.index.pendingRemovals];
        const removals = Draft.normalizeSessionDraftPendingRemovals(requested);
        const removalKeys = new Set(requested.map((pending) => pending.key));
        const explicitKeys = new Set((input.removals ?? []).map((pending) => pending.key));
        const explicit = removals.filter((pending) => explicitKeys.has(pending.key));
        const removed = new Set(removals.map((pending) => pending.key));
        const retained = input.index.entries.filter((entry) => !removed.has(entry.key));
        const entries = Draft.normalizeSessionDraftIndexEntries(retained);
        const index = { ...input.index, entries, pendingRemovals: removals };
        if (
          removalKeys.size > Draft.SESSION_DRAFT_MAX_PENDING_REMOVALS ||
          removals.length !== removalKeys.size ||
          entries.length !== retained.length ||
          !Draft.SessionDraftIndexSchema.safeParse(index).success ||
          (Draft.measureSessionDraftStoredValueBytes(index) ?? Infinity) >
            Draft.SESSION_DRAFT_MAX_INDEX_BYTES
        )
          return result({ ok: false, code: 'STORAGE_FAILURE' });
        if (input.envelope) {
          const parsed = Draft.SessionDraftEnvelopeSchema.safeParse(input.envelope.value);
          const entry = index.entries.find((candidate) => candidate.key === input.envelope?.key);
          const expected = parsed.success
            ? Draft.createSessionDraftIndexEntry(input.envelope.key, parsed.data)
            : undefined;
          if (
            !parsed.success ||
            !Draft.matchesSessionDraftStorageRecord(input.envelope.key, parsed.data) ||
            JSON.stringify(entry) !== JSON.stringify(expected) ||
            removed.has(input.envelope.key)
          )
            return result({ ok: false, code: 'STORAGE_FAILURE' });
        }
        const writes = tombstoneWrites(index, explicit);
        if (input.envelope) writes[input.envelope.key] = input.envelope.value;
        const verified = verifiedIndex !== undefined;
        verifiedIndex = undefined;
        await area.setMany(writes);
        const committed = await drain(index, explicit);
        if (
          verified &&
          !input.envelope?.value.legacyCleanup &&
          committed.pendingRemovals.length === 0
        )
          verifiedIndex = JSON.stringify(committed);
        return result({ ok: true, index: committed });
      } catch {
        return result({ ok: false, code: 'STORAGE_FAILURE' });
      }
    }
  };
}
export type SessionDraftStoreStorage = ReturnType<typeof createSessionDraftStoreStorage>;
export async function commitSessionDraftMutation(
  storage: SessionDraftStoreStorage,
  input: Mutation.SessionDraftMutationCommitInput<SessionDraftStorageSnapshot>
) {
  const receipt = createSessionDraftMutationReceipt(
    {
      ...input.plan.receipt,
      digest: input.digest,
      ...(input.plan.envelope
        ? { resultDigest: await createSessionDraftValueDigest(input.plan.envelope) }
        : {})
    },
    input.now
  );
  const receipts =
    input.plan.keepReceipt === false
      ? input.receipts
      : addSessionDraftMutationReceipt(input.receipts, receipt, input.now);
  const receiptEntries = input.plan.entries ?? input.snapshot.index.entries;
  const base = Draft.replaceSessionDraftIndexEntries(
    input.snapshot.index,
    receiptEntries,
    receipts
  );
  const envelopePlan = input.plan.envelope
    ? Draft.planSessionDraftEnvelopeIndex({
        index: base,
        key: input.plan.receipt.key,
        record: input.plan.envelope,
        receipts,
        ...(input.plan.applyRetention
          ? { retention: { now: input.now, policy: input.retention, maxEntries: input.maxEntries } }
          : {})
      })
    : { index: base, removedKeys: [] };
  const removedKeys = [...(input.plan.removedKeys ?? []), ...envelopePlan.removedKeys];
  return storage.commit({
    index: envelopePlan.index,
    ...(input.plan.envelope
      ? { envelope: { key: input.plan.receipt.key, value: input.plan.envelope } }
      : {}),
    removals: createSessionDraftPendingRemovals(receipt, removedKeys)
  });
}
