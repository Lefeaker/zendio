import { z } from 'zod';
import { sha256Hex } from '@shared/sessionDrafts/pageIdentity';
import { isObjectRecord } from '@shared/guards/object';
import { normalizeVideoScreenshotCacheRef } from '@shared/videoScreenshotCache/types';
import { packLargeComments } from '@shared/sessionDrafts/largeComments';
import { getSessionDraftLeaseDocumentId } from '@shared/sessionDrafts/leaseDocumentIdentity';
import {
  createSessionDraftValueDigest,
  createSessionDraftRequestDigest,
  formatSessionDraftReceiptReplay
} from './sessionDraftStoreReceipts';
import type * as Draft from '../../shared/sessionDrafts';
import { SESSION_DRAFT_MAX_RECEIPTS } from '@shared/sessionDrafts/types';
import type { SessionDraftStoreTransactionContext } from './sessionDraftOwnerLivenessProbe';
import {
  mutateSessionDraftLeaseTransition,
  saveSessionDraftTransition,
  type SessionDraftEnvelopeMutationRequest
} from './sessionDraftStoreMutations';
import { validEviction } from './sessionDraftStorageRecords';
const editableText = z.object({
  highlights: z.array(z.object({ comment: z.string() })).optional(),
  commentDrafts: z.record(z.string()).optional(),
  notebook: z.string().optional(),
  compressedComments: z.string().optional()
});

export async function transitionDraftEnvelope(
  current: Parameters<typeof saveSessionDraftTransition>[0],
  request: SessionDraftEnvelopeMutationRequest,
  owner: Draft.SessionDraftTrustedOwnerContext,
  context: Pick<
    SessionDraftStoreTransactionContext,
    'now' | 'leaseId' | 'retention' | 'documentId'
  >,
  receipts: readonly Draft.SessionDraftMutationReceipt[]
): Promise<Draft.SessionDraftTransitionResult> {
  const mutationContext = {
    now: context.now(),
    retentionMs: context.retention.retentionMs,
    owner,
    newLeaseId: context.leaseId(),
    documentId: context.documentId
  };
  if (
    request.operation === 'save' &&
    request.emptyClaim &&
    !current &&
    !(await validEmptyClaim(request.emptyClaim, request.key, request.draft, owner, receipts))
  )
    return { outcome: 'conflict', code: 'RECORD_CHANGED' };
  if (
    request.operation === 'save' &&
    (request.evicted || request.requestId.startsWith('recreate-')) &&
    (current || !(await validEviction(request, owner, context.documentId, receipts)))
  )
    return { outcome: 'conflict', code: 'RECORD_CHANGED' };
  const transitioned =
    request.operation === 'save'
      ? saveSessionDraftTransition(current, request, mutationContext)
      : request.operation === 'releaseLease' && request.afterSave
        ? await releaseWithInput(current, request, mutationContext, receipts)
        : mutateSessionDraftLeaseTransition(current, request, mutationContext);
  if (transitioned.outcome === 'conflict') return transitioned;
  if (request.operation === 'releaseLease' && request.afterSave)
    transitioned.envelope.payload = request.afterSave.payload;
  if (request.operation === 'save' || (request.operation === 'releaseLease' && request.afterSave)) {
    const draft = transitioned.envelope;
    const captures = draft.payload.captures;
    if (
      !editableText.safeParse(draft.payload).success ||
      (captures !== undefined &&
        (!Array.isArray(captures) ||
          !captures.every((row) => {
            if (!isObjectRecord(row)) return false;
            if (row.comment !== undefined) return typeof row.comment === 'string';
            // Existing screenshot references can be retained without a text slot.
            if (draft.mode !== 'video' || row.kind !== 'timestamp') return false;
            const ref = normalizeVideoScreenshotCacheRef(row.screenshotRef);
            return ref && ref.captureId === row.id && ref.pageKey === draft.pageKey;
          })))
    )
      return { outcome: 'conflict', code: 'PAYLOAD_INVALID' };
    draft.payload = await packLargeComments(draft.payload, draft, draft.legacyCleanup);
  }
  return transitioned;
}

async function releaseWithInput(
  current: Parameters<typeof saveSessionDraftTransition>[0],
  request: Draft.SessionDraftReleaseLeaseRequest,
  context: Parameters<typeof saveSessionDraftTransition>[2],
  receipts: readonly Draft.SessionDraftMutationReceipt[]
): Promise<Draft.SessionDraftTransitionResult> {
  const { afterSave, key, expectedRevision } = request;
  const conflict = { outcome: 'conflict', code: 'REVISION_CONFLICT' } as const;
  if (!afterSave || afterSave.requestId === request.requestId) return conflict;
  const { payload, ifUnchanged, competingSaveId } = afterSave;
  let prior = receipts.find((item) => item.requestId === afterSave.requestId);
  if (competingSaveId) {
    // An in-flight renewal and a save can contend for exactly one revision.
    // Only one can have committed. Both are still bound to the current digest.
    const saved = receipts.find((item) => item.requestId === competingSaveId);
    if (
      request.leaseId === null ||
      typeof ifUnchanged !== 'number' ||
      expectedRevision !== ifUnchanged + 1 ||
      current?.schemaVersion !== 2 ||
      !current.lease ||
      current.lease.owner.windowId !== context.owner.windowId ||
      getSessionDraftLeaseDocumentId(current.lease.leaseId) !== context.documentId ||
      competingSaveId === request.requestId ||
      competingSaveId === afterSave.requestId ||
      (prior && (saved || prior.operation !== 'renew')) ||
      (saved && saved.operation !== 'save')
    )
      return conflict;
    prior ??= saved;
  }
  const proof =
    request.leaseId === null &&
    request.creationProof &&
    afterSave.requestId === 'create-' + sha256Hex(request.creationProof);

  // A first message may never have reached this writer. Create only when
  // this exact key has neither a record nor any retained mutation history.
  if (!current) {
    if (
      !proof ||
      prior ||
      typeof ifUnchanged !== 'object' ||
      (payload.mode ?? 'video') !== ifUnchanged.mode
    )
      return conflict;
    // An empty selection proves that a missing first message is still recent.
    // Never treat a deleted, expired or rebuilt history as proof of absence.
    const { emptyClaim, ...metadata } = ifUnchanged;
    if (!(await validEmptyClaim(emptyClaim, key, metadata, context.owner, receipts)))
      return conflict;
    const created = saveSessionDraftTransition(
      undefined,
      {
        operation: 'save',
        requestId: request.requestId,
        key,
        expectedRevision: null,
        draft: { ...metadata, payload }
      },
      context
    );
    if (created.outcome === 'success') {
      created.envelope.status = 'restorable';
      delete created.envelope.lease;
    }
    return created;
  }

  if (current.schemaVersion !== 2 || !current.lease)
    return { outcome: 'conflict', code: 'LEASE_REQUIRED' };
  if ((payload.mode ?? 'video') !== current.mode) return conflict;
  if (prior) {
    if (
      prior.key !== key ||
      prior.revision !== expectedRevision ||
      !(
        (prior.operation === 'save' && prior.outcome === 'saved') ||
        (prior.operation === 'renew' && prior.outcome === 'renewed' && request.leaseId !== null)
      )
    )
      return conflict;
  } else {
    // No commit for the missing request. An explicit base permits only
    // the exact, unchanged active state, never a newer or re-claimed lease.
    if (
      typeof ifUnchanged !== 'number' ||
      request.leaseId === null ||
      current.lease.owner.windowId !== context.owner.windowId ||
      getSessionDraftLeaseDocumentId(current.lease.leaseId) !== context.documentId ||
      ifUnchanged !== current.revision ||
      expectedRevision !== ifUnchanged + 1
    )
      return conflict;
    request = { ...request, expectedRevision: ifUnchanged };
  }
  const receipt =
    prior ?? receipts.find((item) => item.key === key && item.revision === current.revision);
  if (
    !receipt ||
    (await formatSessionDraftReceiptReplay(receipt, { key, envelope: current })).replay
      .requiresReadExact
  )
    return { outcome: 'conflict', code: 'LEASE_CONFLICT' };
  if (current.payload.exportAttempt !== undefined || payload.exportAttempt !== undefined) {
    const [previous, latest] = await Promise.all(
      [current.payload, payload].map(({ exportAttempt }) =>
        createSessionDraftValueDigest({ exportAttempt })
      )
    );
    if (previous !== latest) return { outcome: 'conflict', code: 'RECORD_CHANGED' };
  }
  const { leaseId } = current.lease;
  if (request.leaseId === null) {
    const boundDocument = getSessionDraftLeaseDocumentId(leaseId);
    const sameOrigin =
      boundDocument || context.documentId
        ? !!boundDocument && context.documentId === boundDocument
        : proof && current.lease.owner.windowId === context.owner.windowId;
    if (!sameOrigin || expectedRevision !== 1)
      return { outcome: 'conflict', code: 'LEASE_CONFLICT' };
    request = { ...request, leaseId };
  }
  return mutateSessionDraftLeaseTransition(current, request, context);
}

// Only a fresh, successful absence check by this owner grants create-only
// recovery. After deletion, expiry, index loss or a tied eviction, fail closed.
async function validEmptyClaim(
  requestId: string,
  key: string,
  { mode, pageUrl }: Pick<Draft.SessionDraftSaveRequest['draft'], 'mode' | 'pageUrl'>,
  owner: Draft.SessionDraftTrustedOwnerContext,
  receipts: readonly Draft.SessionDraftMutationReceipt[]
) {
  const claim = receipts.find((item) => item.requestId === requestId);
  if (
    !claim ||
    claim.operation !== 'claim' ||
    claim.outcome !== 'none' ||
    receipts.some((item) => item.key === key) ||
    (receipts.length >= SESSION_DRAFT_MAX_RECEIPTS &&
      !receipts.some((item) => item.timestamp < claim.timestamp))
  )
    return false;
  return (
    claim.digest ===
    (await createSessionDraftRequestDigest(
      { operation: 'selectAndClaim', requestId, mode, pageUrl },
      owner
    ))
  );
}
