import * as Draft from '../../shared/sessionDrafts';
import {
  beginSessionDraftMutation,
  createSessionDraftValueDigest,
  formatSessionDraftReceiptReplay
} from './sessionDraftStoreReceipts';
import { validateSessionDraftEnvelope } from './sessionDraftStoreSelection';
import {
  retrySessionDraftLegacyCleanup,
  type SessionDraftTransactionContext
} from './sessionDraftOwnerLivenessProbe';
import {
  commitSessionDraftMutation,
  type SessionDraftStorageSnapshot,
  type SessionDraftStoreStorage
} from './sessionDraftStoreStorage';
import { saveSessionDraftTransition } from './sessionDraftStoreMutations';
type SessionDraftStoreTransactionContext = SessionDraftTransactionContext<SessionDraftStoreStorage>;

function migrationConflict(
  code: Draft.SessionDraftConflictCode
): Draft.SessionDraftEnvelopeMutationResult {
  return { outcome: 'conflict', code };
}
function snapshotRecord(snapshot: SessionDraftStorageSnapshot, key: string) {
  return snapshot.records.find((item) => item.key === key)?.record;
}
export async function migrateLegacyVideoCapture(
  context: SessionDraftStoreTransactionContext,
  request: Draft.SessionDraftMigrateLegacyVideoCaptureRequest,
  ownerInput: object | null | undefined,
  senderUrl: string | undefined
): Promise<Draft.SessionDraftEnvelopeMutationResult> {
  const owner = Draft.SessionDraftTrustedOwnerContextSchema.safeParse(ownerInput);
  const legacyIdentity = Draft.parseLegacyVideoCaptureIdentity(senderUrl);
  if (!owner.success) return migrationConflict('OWNER_CONTEXT_INVALID');
  if (
    !legacyIdentity ||
    legacyIdentity.storageKey !== request.legacyKey ||
    request.draft.mode !== 'video' ||
    request.draft.pageUrl !== senderUrl ||
    Draft.createSessionDraftStorageIdentity(request.draft).key !== request.key
  )
    return migrationConflict('MIGRATION_INPUT_INVALID');
  const canonical = Draft.decodeLegacyVideoCapture(
    Draft.normalizeSessionDraftStoredValue(request.canonicalLegacy)
  );
  if (!canonical.ok || canonical.value.entries.length === 0)
    return migrationConflict('MIGRATION_INPUT_INVALID');
  if (
    (await Draft.digestLegacyVideoCaptureJson(canonical.canonicalJson)) !== request.canonicalDigest
  )
    return migrationConflict('MIGRATION_INPUT_INVALID');
  const payload = request.draft.payload as Record<string, unknown>;
  if (
    (await createSessionDraftValueDigest({ captures: canonical.value.entries })) !==
    (await createSessionDraftValueDigest({ captures: payload.captures }))
  )
    return migrationConflict('MIGRATION_INPUT_INVALID');
  const loaded = await context.storage.load();
  if (!loaded.ok) return { outcome: 'recovery_failed', code: loaded.code };
  const cleanup = await retrySessionDraftLegacyCleanup(context, loaded.snapshot);
  if (cleanup.blocked) return migrationConflict('MIGRATION_CLEANUP_PENDING');
  const snapshot = cleanup.snapshot;
  const started = await beginSessionDraftMutation({
    request,
    operation: 'migrate',
    exactKey: request.key,
    receipts: snapshot.index.receipts,
    now: context.now(),
    owner: owner.data
  });
  if (started.kind === 'reuse') return migrationConflict('REQUEST_ID_REUSE');
  if (started.kind === 'replay') {
    const current = snapshotRecord(snapshot, request.key);
    const replayed = await formatSessionDraftReceiptReplay(
      started.receipt,
      current?.schemaVersion === 2 ? { key: request.key, envelope: current } : undefined
    );
    return started.receipt.outcome === 'migrated' && started.receipt.revision !== undefined
      ? { outcome: 'migrated', revision: started.receipt.revision, ...replayed }
      : migrationConflict('STORAGE_FAILURE');
  }

  const recovered = snapshot.index.receipts.find(
    (receipt) =>
      receipt.operation === 'migrate' &&
      receipt.outcome === 'migrated' &&
      receipt.key === request.key &&
      receipt.digest === started.digest &&
      receipt.revision !== undefined
  );
  if (recovered?.revision !== undefined) {
    const current = snapshotRecord(snapshot, request.key);
    return {
      outcome: 'migrated',
      revision: recovered.revision,
      ...(await formatSessionDraftReceiptReplay(
        recovered,
        current?.schemaVersion === 2 ? { key: request.key, envelope: current } : undefined
      ))
    };
  }

  const raw = await context.storage.readLegacyValue(request.legacyKey);
  if (raw !== undefined) {
    const decoded = Draft.decodeLegacyVideoCapture(raw);
    if (!decoded.ok || decoded.value.entries.length === 0)
      return migrationConflict('MIGRATION_INPUT_INVALID');
    const [rawDigest, canonicalDigest] = await Promise.all([
      Draft.digestLegacyVideoCaptureJson(decoded.rawCanonicalJson),
      Draft.digestLegacyVideoCaptureJson(decoded.canonicalJson)
    ]);
    if (
      rawDigest !== request.rawDigest ||
      canonicalDigest !== request.canonicalDigest ||
      decoded.canonicalJson !== canonical.canonicalJson
    )
      return migrationConflict('MIGRATION_SOURCE_CHANGED');
  }
  return commitSessionDraftLegacyMigration(context, {
    request,
    owner: owner.data,
    snapshot,
    digest: started.digest,
    receipts: started.receipts,
    expectedPayloadDigest: await createSessionDraftValueDigest(request.draft.payload),
    rawExists: raw !== undefined
  });
}

async function commitSessionDraftLegacyMigration(
  context: SessionDraftStoreTransactionContext,
  input: {
    request: Draft.SessionDraftMigrateLegacyVideoCaptureRequest;
    owner: Draft.SessionDraftTrustedOwnerContext;
    snapshot: SessionDraftStorageSnapshot;
    digest: string;
    receipts: Draft.SessionDraftMutationReceipt[];
    expectedPayloadDigest: string;
    rawExists: boolean;
  }
): Promise<Draft.SessionDraftEnvelopeMutationResult> {
  const { request } = input;
  let snapshot = input.snapshot;
  let current = snapshotRecord(snapshot, request.key);
  if (!input.rawExists && (current?.schemaVersion !== 2 || !current.legacyCleanup))
    return { outcome: 'conflict', code: 'MIGRATION_SOURCE_CHANGED' };
  if (current?.schemaVersion === 1) return { outcome: 'conflict', code: 'DRAFT_EXISTS' };
  if (!current) {
    if (!input.rawExists) return { outcome: 'conflict', code: 'MIGRATION_SOURCE_CHANGED' };
    if (snapshot.records.length >= context.maxEntries)
      return { outcome: 'conflict', code: 'CAPACITY_EXCEEDED' };
    const transitioned = saveSessionDraftTransition(
      undefined,
      {
        operation: 'save',
        requestId: request.requestId,
        key: request.key,
        expectedRevision: null,
        draft: request.draft
      },
      {
        now: context.now(),
        retentionMs: context.retention.retentionMs,
        owner: input.owner,
        newLeaseId: context.leaseId()
      }
    );
    if (transitioned.outcome === 'conflict') return transitioned;
    const obligation: Draft.SessionDraftLegacyCleanupObligation = {
      state: 'pending',
      legacyKey: request.legacyKey,
      v2Key: request.key,
      rawDigest: request.rawDigest,
      canonicalDigest: request.canonicalDigest,
      v2PayloadDigest: input.expectedPayloadDigest,
      requestDigest: input.digest
    };
    const pending = { ...transitioned.envelope, legacyCleanup: obligation };
    const accepted = validateSessionDraftEnvelope(pending, context.maxBytes);
    if (accepted.outcome === 'conflict') return accepted;
    const planned = Draft.planSessionDraftEnvelopeIndex({
      index: snapshot.index,
      key: request.key,
      record: accepted.envelope,
      receipts: input.receipts
    });
    const committed = await context.storage.commit({
      index: planned.index,
      envelope: { key: request.key, value: accepted.envelope }
    });
    if (!committed.ok || !(await context.storage.verifyMigrationCommit(request.key, obligation)))
      return { outcome: 'conflict', code: 'STORAGE_FAILURE' };
    const reloaded = await context.storage.load();
    if (!reloaded.ok) return { outcome: 'recovery_failed', code: reloaded.code };
    snapshot = reloaded.snapshot;
    current = snapshotRecord(snapshot, request.key);
  }
  if (current?.schemaVersion !== 2) return { outcome: 'conflict', code: 'MIGRATION_INPUT_INVALID' };
  if (
    (await createSessionDraftValueDigest(current.payload)) !== input.expectedPayloadDigest ||
    (current.legacyCleanup &&
      (current.legacyCleanup.requestDigest !== input.digest ||
        current.legacyCleanup.legacyKey !== request.legacyKey ||
        current.legacyCleanup.rawDigest !== request.rawDigest ||
        current.legacyCleanup.canonicalDigest !== request.canonicalDigest ||
        current.legacyCleanup.v2PayloadDigest !== input.expectedPayloadDigest))
  )
    return { outcome: 'conflict', code: 'MIGRATION_SOURCE_CHANGED' };
  if (input.rawExists && !(await context.storage.removeLegacyValue(request.legacyKey)))
    return { outcome: 'conflict', code: 'MIGRATION_CLEANUP_PENDING' };
  const cleared = { ...current };
  delete cleared.legacyCleanup;
  const saved = await commitSessionDraftMutation(context.storage, {
    snapshot,
    digest: input.digest,
    receipts: input.receipts,
    plan: {
      receipt: {
        requestId: request.requestId,
        operation: 'migrate',
        key: request.key,
        outcome: 'migrated',
        revision: cleared.revision
      },
      envelope: cleared
    },
    now: context.now(),
    retention: context.retention,
    maxEntries: context.maxEntries
  });
  return saved.ok
    ? { outcome: 'migrated', revision: cleared.revision, envelope: cleared }
    : { outcome: 'conflict', code: 'MIGRATION_CLEANUP_PENDING' };
}
