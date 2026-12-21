import {
  matchesSessionDraftPageIdentity,
  type SessionDraftEnvelope,
  type SessionDraftEnvelopeMutationResult,
  type SessionDraftRenewLeaseRequest,
  type SessionDraftMode
} from '../../shared/sessionDrafts';

/** Per-client observations only; the background store remains the durable writer. */
export function createSessionDraftClientState() {
  const renewals = new Map<string, SessionDraftRenewLeaseRequest>();
  const envelopes = new Map<string, SessionDraftEnvelope>();
  const leases = new Map<string, Set<Promise<SessionDraftEnvelopeMutationResult>>>();
  return {
    get: (key: string) => envelopes.get(key),
    set(key: string, envelope: SessionDraftEnvelope) {
      const previous = envelopes.get(key);
      if (!previous || envelope.revision >= previous.revision) envelopes.set(key, envelope);
    },
    delete: (key: string) => envelopes.delete(key),
    renewal: (key: string) => renewals.get(key),
    trackLease(
      key: string,
      operation: Promise<SessionDraftEnvelopeMutationResult>,
      renewal?: SessionDraftRenewLeaseRequest
    ) {
      if (renewal) renewals.set(key, renewal);
      const pending = leases.get(key) ?? new Set<Promise<SessionDraftEnvelopeMutationResult>>();
      leases.set(key, pending);
      const completion = operation.finally(() => {
        if (renewal && renewals.get(key) === renewal) renewals.delete(key);
        pending.delete(completion);
        if (pending.size === 0) leases.delete(key);
      });
      pending.add(completion);
      return completion;
    },
    async settleLeases(key: string): Promise<boolean> {
      const pending = leases.get(key);
      if (!pending) return false;
      const results = await Promise.allSettled([...pending]);
      return results.some(
        (result) =>
          result.status === 'rejected' ||
          result.value.outcome === 'conflict' ||
          result.value.outcome === 'recovery_failed'
      );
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
