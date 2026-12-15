import type * as Storage from '../../platform/interfaces/storage';
import * as Draft from '../../shared/sessionDrafts';
import { pruneSessionDraftMutationReceipts } from './sessionDraftStoreReceipts';
type StoredValue = Draft.SessionDraftStoredValue;
type StorageArea = Storage.EnumerableStorageAreaService;
export type SessionDraftStoredRecord = { key: string; record: Draft.SessionDraftRecord };
export function quarantine(value: StoredValue, capturedAt: number) {
  const text = JSON.stringify(value);
  const byteLength = text === undefined ? 0 : new TextEncoder().encode(text).length;
  const retained =
    text !== undefined && text.length <= Draft.SESSION_DRAFT_MAX_QUARANTINE_BYTES / 16;
  return {
    capturedAt,
    byteLength,
    truncated: !retained,
    ...(retained ? { value: text } : {})
  };
}
export function tombstoneWrites(
  index: Draft.SessionDraftIndex,
  removals = index.pendingRemovals
): Storage.StorageValueMap {
  const writes: Storage.StorageValueMap = { [Draft.SESSION_DRAFT_INDEX_KEY]: index };
  for (const pending of removals)
    writes[pending.key] = Draft.createSessionDraftRemovalTombstone(pending);
  return writes;
}
export function classify(values: readonly (readonly [string, StoredValue])[]) {
  const records: SessionDraftStoredRecord[] = [];
  const pending: Draft.SessionDraftPendingRemoval[] = [];
  const receipts: Draft.SessionDraftMutationReceipt[] = [];
  const invalidKeys: string[] = [];
  for (const [key, raw] of values) {
    if (!Draft.isExactSessionDraftStorageKey(key) || raw === undefined) continue;
    const tombstone = Draft.SessionDraftRemovalTombstoneSchema.safeParse(raw);
    if (tombstone.success && tombstone.data.key === key) {
      const { schemaVersion, kind, ...removal } = tombstone.data;
      void schemaVersion;
      void kind;
      pending.push(removal);
      const { receiptKey, ...receipt } = removal;
      if (receipt.requestId !== 'index-recovery' || receipt.digest !== '0'.repeat(64)) {
        receipts.push({ ...receipt, key: receiptKey });
      }
      continue;
    }
    const record = Draft.parseSessionDraftRecord(raw);
    if (record && Draft.matchesSessionDraftStorageRecord(key, record)) {
      records.push({ key, record });
    } else {
      invalidKeys.push(key);
    }
  }
  records.sort(Draft.compareSessionDraftStoredRecords);
  invalidKeys.sort(Draft.compareSessionDraftText);
  return { records, pending, receipts, invalidKeys };
}
type RepairSessionDraftIndex = typeof Draft.repairSessionDraftIndex<SessionDraftStoredRecord>;
export type SessionDraftStorageSnapshot = ReturnType<RepairSessionDraftIndex>;
export async function loadExact(
  area: StorageArea,
  now: () => number,
  index: Draft.SessionDraftIndex,
  key: string
) {
  const expected = index.entries.find((entry) => entry.key === key);
  if (!expected) return;
  const raw = await area.getMany<StoredValue>([key]);
  const record = Draft.parseSessionDraftRecord(raw[key]);
  if (
    !record ||
    record.schemaVersion !== 2 ||
    record.legacyCleanup ||
    !Draft.matchesSessionDraftStorageRecord(key, record) ||
    JSON.stringify(expected) !== JSON.stringify(Draft.createSessionDraftIndexEntry(key, record))
  )
    return;
  return {
    index: { ...index, receipts: pruneSessionDraftMutationReceipts(index.receipts, now()) },
    records: [{ key, record }],
    invalidRemovedKeys: [],
    invalidRemovedCount: 0
  } satisfies SessionDraftStorageSnapshot;
}
