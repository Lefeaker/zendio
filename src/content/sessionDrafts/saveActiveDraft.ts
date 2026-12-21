import { sha256Hex } from '@shared/sessionDrafts/pageIdentity';
import { packLargeComments } from '@shared/sessionDrafts/largeComments';
import { conflictError, exactKey, requestId } from './sessionDraftRequestIdentity';
import type { SessionDraftPersister } from './sessionDraftPersister';
import type * as Draft from '../../shared/sessionDrafts';
export interface PendingCompositeSave {
  request: Draft.SessionDraftSaveRequest;
  terminalStatus: Draft.SessionDraftStatus;
  renewed?: Draft.SessionDraftRenewLeaseRequest;
  interrupt?: () => void;
  releaseLeaseRequest?: Draft.SessionDraftReleaseLeaseRequest;
  finalizeExactRequest?: Draft.SessionDraftFinalizeExactRequest;
}

type Recreate = () => { requestId: string; evicted: Draft.SessionDraftEnvelope };
export function createPendingDraftSaves() {
  const byId = new Map<string, PendingCompositeSave>();
  const byKey = new Map<string, string>();
  const uncertain = new Map<string, string>();
  function clear(id: string, key: string) {
    byId.delete(id);
    if (byKey.get(key) === id) byKey.delete(key);
  }
  function observeRenewal(renewal: Draft.SessionDraftRenewLeaseRequest, committed: boolean) {
    const id = byKey.get(renewal.key);
    const pending = id && byId.get(id);
    if (!pending || pending.terminalStatus !== 'active') return;
    const { request, renewed } = pending;
    if (
      request.key !== renewal.key ||
      request.leaseId !== renewal.leaseId ||
      (renewed ? renewed.expectedRevision + 1 : request.expectedRevision) !==
        renewal.expectedRevision
    )
      return;
    // Only a contiguous chain of confirmed renewals supersedes the old save.
    // On a revision conflict the exact save may have won, so keep its ID.
    if (committed) pending.renewed = renewal;
    pending.interrupt?.();
  }
  async function write(
    pending: PendingCompositeSave,
    save: Parameters<typeof saveActiveDraft>[1],
    recreate: Recreate
  ) {
    const { key, leaseId } = pending.request;
    // After an unconfirmed write a missing record can also mean cancellation
    // by a new owner. Never reinterpret such a retry as a new live draft.
    const retry = leaseId && uncertain.get(key) === leaseId;
    if (leaseId) uncertain.set(key, leaseId);
    const result = await saveActiveDraft(pending, save, retry ? undefined : recreate);
    if (result?.outcome === 'saved' && result.envelope) uncertain.delete(key);
    return result;
  }
  return { byId, byKey, clear, observeRenewal, write };
}

async function saveActiveDraft(
  pending: PendingCompositeSave,
  save: (
    request: Draft.SessionDraftSaveRequest
  ) => Promise<Draft.SessionDraftEnvelopeMutationResult>,
  recreate?: Recreate
) {
  if (pending.renewed) return;
  const initial = pending.request;
  let result = await new Promise<Draft.SessionDraftEnvelopeMutationResult>((resolve, reject) => {
    pending.interrupt = () => reject(new Error('REVISION_CONFLICT'));
    void save(initial).then(resolve, reject);
  }).finally(() => {
    delete pending.interrupt;
  });
  // Retention can evict an open page. Recreate only a live editor's own
  // missing record, with create-only semantics and an idempotent new request.
  if (
    recreate &&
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
      ...recreate()
    };
    result = await save(pending.request);
  }
  return result;
}

type Envelope = Draft.SessionDraftClientEnvelope;
type Release = (
  request: Draft.SessionDraftReleaseLeaseRequest
) => Promise<Draft.SessionDraftEnvelopeMutationResult>;

// Never publish a first request's capability through the readable receipts index.
// Legacy/caller-specified IDs remain usable with a trusted document, never as proof.
export function creationRequestId(id: string) {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(id)
    ? 'create-' + sha256Hex(id)
    : id;
}

export function createDraftDispatch(
  pending: Map<string, PendingCompositeSave>,
  renewal: (key: string) => Draft.SessionDraftRenewLeaseRequest | undefined,
  release: Release
) {
  let urgentKey: string | undefined;
  const preparing = new Map<string, (payload: Draft.SessionDraftPayload) => void>();

  // A live page can wait for compression. During a committed exit, transfer
  // the latest raw input to the same background writer without waiting for gzip.
  function pack(key: string, envelope: Envelope, known?: Draft.SessionDraftEnvelope) {
    const raw = envelope.payload as Draft.SessionDraftPayload;
    if (urgentKey === key) {
      urgentKey = undefined;
      return raw;
    }
    return new Promise<Draft.SessionDraftPayload>((resolve, reject) => {
      preparing.set(key, resolve);
      void packLargeComments(raw, envelope, known?.legacyCleanup).then(resolve, reject);
    }).finally(() => preparing.delete(key));
  }

  function releaseAfter(
    previous: Draft.SessionDraftSaveRequest | Draft.SessionDraftRenewLeaseRequest,
    envelope: Envelope,
    proof?: string,
    competingSaveId?: string
  ) {
    const { key, leaseId, expectedRevision } = previous;
    const emptyClaim = previous.operation === 'save' ? previous.emptyClaim : undefined;
    if (key !== exactKey(envelope) || (expectedRevision !== null && !leaseId)) return;
    return release({
      operation: 'releaseLease',
      requestId: requestId('handoff'),
      key,
      ...(leaseId && expectedRevision !== null
        ? { leaseId, expectedRevision: expectedRevision + 1 }
        : {
            leaseId: null,
            expectedRevision: 1 as const,
            ...(proof ? { creationProof: proof } : {})
          }),
      afterSave: {
        requestId: previous.requestId,
        ...(competingSaveId ? { competingSaveId } : {}),
        ...(expectedRevision !== null
          ? { ifUnchanged: expectedRevision }
          : proof && emptyClaim
            ? {
                ifUnchanged: {
                  emptyClaim,
                  draftId: envelope.draftId,
                  pageTitle: envelope.pageTitle,
                  mode: envelope.mode,
                  pageUrl: envelope.pageUrl
                }
              }
            : {}),
        payload: envelope.payload as Draft.SessionDraftPayload
      }
    }).then((result) => {
      if (result.outcome !== 'released' || !result.envelope) throw conflictError(result);
      return result.envelope;
    });
  }
  function releaseAfterSave(id: string, envelope: Envelope) {
    const prior = pending.get(id);
    if (prior?.terminalStatus !== 'active') return;
    if (prior.renewed) return releaseAfter(prior.renewed, envelope);
    const proof =
      prior.request.expectedRevision === null &&
      prior.request.requestId !== id &&
      prior.request.requestId === creationRequestId(id)
        ? id
        : undefined;
    return releaseAfter(prior.request, envelope, proof);
  }

  function exit(
    persister: SessionDraftPersister,
    build: () => Envelope | null,
    accept: (saved: Draft.SessionDraftEnvelope) => void,
    dirty = false
  ) {
    if (!dirty && !persister.hasPending() && !preparing.size) return;
    const latest = build();
    if (!latest || latest.payload.exportAttempt?.outcome === 'saved') return;
    const key = exactKey(latest);
    const interrupt = preparing.get(key);
    interrupt?.(latest.payload as Draft.SessionDraftPayload);
    const renewing = renewal(key);
    const transfer = persister.handoffPending?.(
      (id) => {
        if (!renewing) return releaseAfterSave(id, latest)?.then(accept);
        const active = pending.get(id);
        if (active && active.terminalStatus !== 'active') return;
        const save = active?.request;
        const competing =
          save &&
          save.key === renewing.key &&
          save.leaseId === renewing.leaseId &&
          save.expectedRevision === renewing.expectedRevision
            ? save.requestId
            : undefined;
        return releaseAfter(renewing, latest, undefined, competing)?.then(accept);
      },
      dirty,
      renewing?.requestId
    );
    if (transfer) return transfer;
    // A queued flush that has not started must also send before teardown.
    // This controller can be used again after an in-page URL change.
    if (!interrupt) urgentKey = key;
  }
  return { exit, pack, releaseAfterSave };
}
