import type * as Draft from '../../shared/sessionDrafts';
export interface PendingCompositeSave {
  request: Draft.SessionDraftSaveRequest;
  terminalStatus: Draft.SessionDraftStatus;
  releaseLeaseRequest?: Draft.SessionDraftReleaseLeaseRequest;
  finalizeExactRequest?: Draft.SessionDraftFinalizeExactRequest;
}

export async function saveActiveDraft(
  pending: PendingCompositeSave,
  save: (
    request: Draft.SessionDraftSaveRequest
  ) => Promise<Draft.SessionDraftEnvelopeMutationResult>,
  recreateId: () => string
) {
  let result = await save(pending.request);
  // Retention can evict an open page. Recreate only a live editor's own
  // missing record, with create-only semantics and an idempotent new request.
  if (
    result.outcome === 'conflict' &&
    result.code === 'DRAFT_NOT_FOUND' &&
    pending.request.leaseId &&
    pending.request.expectedRevision !== null &&
    pending.terminalStatus === 'active'
  ) {
    const { operation, key, draft } = pending.request;
    pending.request = {
      operation,
      key,
      draft,
      expectedRevision: null,
      requestId: recreateId()
    };
    result = await save(pending.request);
  }
  return result;
}
