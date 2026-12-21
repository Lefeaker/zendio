import { z } from 'zod';
import { sha256Hex } from '@shared/sessionDrafts/pageIdentity';
import { isObjectRecord } from '@shared/guards/object';
import { normalizeVideoScreenshotCacheRef } from '@shared/videoScreenshotCache/types';
import { packLargeComments } from '@shared/sessionDrafts/largeComments';
import { getSessionDraftLeaseDocumentId } from '@shared/sessionDrafts/leaseDocumentIdentity';
import {
  createSessionDraftValueDigest,
  formatSessionDraftReceiptReplay
} from './sessionDraftStoreReceipts';
import type * as Draft from '../../shared/sessionDrafts';
import type { SessionDraftStoreTransactionContext } from './sessionDraftOwnerLivenessProbe';
import {
  mutateSessionDraftLeaseTransition,
  saveSessionDraftTransition,
  type SessionDraftEnvelopeMutationRequest
} from './sessionDraftStoreMutations';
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
  if (request.operation === 'releaseLease' && request.afterSave) {
    const { afterSave, key, expectedRevision } = request;
    const receipt = receipts.find(
      (item) =>
        item.requestId === afterSave.requestId &&
        ((item.operation === 'save' && item.outcome === 'saved') ||
          (item.operation === 'renew' && item.outcome === 'renewed' && request.leaseId !== null)) &&
        item.key === key &&
        item.revision === expectedRevision
    );
    if (!receipt || (afterSave.payload.mode ?? 'video') !== current?.mode)
      return { outcome: 'conflict', code: 'REVISION_CONFLICT' };
    if (current.schemaVersion !== 2 || !current.lease)
      return { outcome: 'conflict', code: 'LEASE_REQUIRED' };
    if (
      (await formatSessionDraftReceiptReplay(receipt, { key, envelope: current })).replay
        .requiresReadExact
    )
      return { outcome: 'conflict', code: 'LEASE_CONFLICT' };
    // Edits made while the old file is uncertain must never erase its
    // operation, original snapshot or progress. Confirmation uses that snapshot.
    if (
      current.payload.exportAttempt !== undefined ||
      afterSave.payload.exportAttempt !== undefined
    ) {
      const [previous, latest] = await Promise.all(
        [current.payload, afterSave.payload].map(({ exportAttempt }) =>
          createSessionDraftValueDigest({ exportAttempt })
        )
      );
      if (previous !== latest) return { outcome: 'conflict', code: 'RECORD_CHANGED' };
    }
    if (request.leaseId === null) {
      // Only the issuing document may finish a create whose reply is still
      // pending. A deleted and recreated record can also have revision one.
      const { lease } = current;
      const { leaseId } = lease;
      const boundDocument = getSessionDraftLeaseDocumentId(leaseId);
      // The creation UUID stays in the originating client. Only its commitment
      // is sent with the first save. A document binding always takes precedence.
      const sameOrigin =
        boundDocument || context.documentId
          ? !!boundDocument && context.documentId === boundDocument
          : request.creationProof &&
            lease.owner.windowId === owner.windowId &&
            afterSave.requestId === 'create-' + sha256Hex(request.creationProof);
      if (!sameOrigin || expectedRevision !== 1)
        return { outcome: 'conflict', code: 'LEASE_CONFLICT' };
      request = { ...request, leaseId };
    }
  }
  const transitioned =
    request.operation === 'save'
      ? saveSessionDraftTransition(current, request, mutationContext)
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
