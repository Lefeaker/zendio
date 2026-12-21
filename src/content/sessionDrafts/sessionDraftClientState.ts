import { conflictError, exactKey } from './sessionDraftRequestIdentity';
import {
  matchesSessionDraftPageIdentity,
  type SessionDraftEnvelope,
  type SessionDraftEnvelopeMutationResult,
  type SessionDraftRenewLeaseRequest,
  type SessionDraftMode
} from '../../shared/sessionDrafts';

/** Per-client observations only; the background store remains the durable writer. */
export function createSessionDraftClientState(
  send: (request: SessionDraftRenewLeaseRequest) => Promise<SessionDraftEnvelopeMutationResult>
) {
  const renewals = new Map<string, SessionDraftRenewLeaseRequest>();
  const envelopes = new Map<string, SessionDraftEnvelope>();
  const leases = new Map<string, Set<Promise<SessionDraftEnvelopeMutationResult>>>();
  function set(key: string, envelope: SessionDraftEnvelope) {
    const previous = envelopes.get(key);
    if (previous && previous.revision > envelope.revision) return;
    envelopes.set(key, envelope);
    const pending = renewals.get(key);
    if (
      pending &&
      (pending.leaseId !== envelope.lease?.leaseId || pending.expectedRevision < envelope.revision)
    )
      renewals.delete(key);
  }
  function trackLease(key: string, operation: Promise<SessionDraftEnvelopeMutationResult>) {
    const pending = leases.get(key) ?? new Set<Promise<SessionDraftEnvelopeMutationResult>>();
    leases.set(key, pending);
    const completion = operation.finally(() => {
      pending.delete(completion);
      if (pending.size === 0) leases.delete(key);
    });
    pending.add(completion);
    return completion;
  }
  function renewLease(request: SessionDraftRenewLeaseRequest) {
    const { key, leaseId, expectedRevision } = request;
    const prior = renewals.get(key);
    const attempt =
      prior?.leaseId === leaseId && prior.expectedRevision === expectedRevision ? prior : request;
    renewals.set(key, attempt);
    // Transport rejection and storage failure do not reveal which revision
    // committed. Retry this identity instead of adopting an arbitrary read.
    return trackLease(
      key,
      send(attempt).then((result) => {
        if (result.outcome === 'renewed' && result.envelope) {
          if (
            result.envelope.lease?.leaseId !== leaseId ||
            result.envelope.revision !== expectedRevision + 1 ||
            exactKey(result.envelope) !== key
          )
            throw Error('SESSION_DRAFT_RESPONSE_INVALID');
          set(key, result.envelope);
        } else if (
          result.outcome === 'conflict' &&
          result.code !== 'STORAGE_FAILURE' &&
          renewals.get(key) === attempt
        ) {
          renewals.delete(key);
        }
        return result;
      })
    );
  }
  return {
    get: (key: string) => envelopes.get(key),
    set,
    delete: (key: string) => {
      renewals.delete(key);
      envelopes.delete(key);
    },
    renewal: (key: string) => renewals.get(key),
    renewLease,
    trackLease,
    async settleLeases(key: string) {
      const pending = leases.get(key);
      if (pending) await Promise.allSettled([...pending]);
      const unknown = renewals.get(key);
      if (!unknown) return;
      const result = await renewLease(unknown);
      if (result.outcome !== 'renewed' || !result.envelope) throw conflictError(result);
    }
  };
}

export function assertSessionDraftRestorePage(
  draft: { mode: SessionDraftMode; pageUrl: string } | undefined,
  pageUrl: string
): void {
  if (draft && !matchesSessionDraftPageIdentity(draft, { mode: draft.mode, pageUrl })) {
    throw new Error('SESSION_DRAFT_RESTORE_PAGE_CHANGED');
  }
}
