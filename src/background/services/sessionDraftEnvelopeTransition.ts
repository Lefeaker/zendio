import type * as Draft from '../../shared/sessionDrafts';
import type { SessionDraftStoreTransactionContext } from './sessionDraftOwnerLivenessProbe';
import {
  mutateSessionDraftLeaseTransition,
  saveSessionDraftTransition,
  type SessionDraftEnvelopeMutationRequest
} from './sessionDraftStoreMutations';
export function transitionDraftEnvelope(
  current: Parameters<typeof saveSessionDraftTransition>[0],
  request: SessionDraftEnvelopeMutationRequest,
  owner: Draft.SessionDraftTrustedOwnerContext,
  context: Pick<
    SessionDraftStoreTransactionContext,
    'now' | 'leaseId' | 'retention' | 'documentId'
  >,
  receipts: readonly Draft.SessionDraftMutationReceipt[]
) {
  const mutationContext = {
    now: context.now(),
    retentionMs: context.retention.retentionMs,
    owner,
    newLeaseId: context.leaseId(),
    documentId: context.documentId
  };
  const transitioned =
    request.operation === 'save'
      ? saveSessionDraftTransition(current, request, mutationContext)
      : mutateSessionDraftLeaseTransition(current, request, mutationContext);
  if (transitioned.outcome === 'conflict') return transitioned;
  // The page may be gone before the previous save callback runs. Commit
  // its successor in the release itself, under the exact lease validated
  // above. Neither a guessed revision nor a receipt from another draft works.
  if (request.operation === 'releaseLease' && request.afterSave) {
    const handoff = request.afterSave;
    if (
      transitioned.envelope.mode !== 'video' ||
      !receipts.some(
        (receipt) =>
          receipt.requestId === handoff.requestId &&
          receipt.operation === 'save' &&
          receipt.outcome === 'saved' &&
          receipt.key === request.key &&
          receipt.revision === request.expectedRevision
      )
    )
      return { outcome: 'conflict', code: 'REVISION_CONFLICT' } as const;
    transitioned.envelope.payload = handoff.payload;
  }
  return transitioned;
}
