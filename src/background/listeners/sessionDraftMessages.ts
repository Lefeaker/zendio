import type { MessageSenderInfo } from '../../platform/interfaces/messaging';
import * as Draft from '../../shared/sessionDrafts';
export type SessionDraftMessageResult =
  | Draft.SessionDraftReadExactResult
  | Draft.SessionDraftListResult
  | Draft.SessionDraftEnvelopeMutationResult
  | Draft.SessionDraftRemoveResult
  | Draft.SessionDraftPruneResult
  | Draft.SessionDraftSelectAndClaimResult;
export interface SessionDraftMessageStore {
  withScreenshotReferences?: import('../services/sessionDraftStore').SessionDraftStore['withScreenshotReferences'];
  readExact(
    request: Draft.SessionDraftReadExactRequest
  ): Promise<Draft.SessionDraftReadExactResult>;
  save(
    request: Draft.SessionDraftSaveRequest,
    owner: Draft.SessionDraftTrustedOwnerContext,
    documentId?: string
  ): Promise<Draft.SessionDraftEnvelopeMutationResult>;
  finalizeExact(
    request: Draft.SessionDraftFinalizeExactRequest,
    owner: Draft.SessionDraftTrustedOwnerContext,
    documentId?: string
  ): Promise<Draft.SessionDraftEnvelopeMutationResult>;
  removeExact(
    request: Draft.SessionDraftRemoveExactRequest,
    owner: Draft.SessionDraftTrustedOwnerContext,
    documentId?: string
  ): Promise<Draft.SessionDraftRemoveResult>;
  renewLease(
    request: Draft.SessionDraftRenewLeaseRequest,
    owner: Draft.SessionDraftTrustedOwnerContext,
    documentId?: string
  ): Promise<Draft.SessionDraftEnvelopeMutationResult>;
  releaseLease(
    request: Draft.SessionDraftReleaseLeaseRequest,
    owner: Draft.SessionDraftTrustedOwnerContext,
    documentId?: string
  ): Promise<Draft.SessionDraftEnvelopeMutationResult>;
  migrateLegacyVideoCapture(
    request: Draft.SessionDraftMigrateLegacyVideoCaptureRequest,
    owner: Draft.SessionDraftTrustedOwnerContext,
    senderUrl: string | undefined,
    documentId?: string
  ): Promise<Draft.SessionDraftEnvelopeMutationResult>;
  prune(request: Draft.SessionDraftPruneRequest): Promise<Draft.SessionDraftPruneResult>;
  list(request: Draft.SessionDraftListRequest): Promise<Draft.SessionDraftListResult>;
  selectAndClaim(
    request: Draft.SessionDraftSelectAndClaimRequest,
    owner: Draft.SessionDraftTrustedOwnerContext,
    documentId?: string
  ): Promise<Draft.SessionDraftSelectAndClaimResult>;
}
export interface SessionDraftRuntimeDependencies {
  sessionDraftStore: SessionDraftMessageStore;
  resolveSessionDraftOwner(
    sender: MessageSenderInfo
  ): Promise<Draft.SessionDraftTrustedOwnerContext | null>;
}
export function trustedSessionDraftOwner(
  sender: MessageSenderInfo
): Draft.SessionDraftTrustedOwnerContext | null {
  const parsed = Draft.SessionDraftTrustedOwnerContextSchema.safeParse({
    tabId: sender.tabId,
    frameId: sender.frameId,
    ...(sender.windowId === undefined ? {} : { windowId: sender.windowId })
  });
  return parsed.success ? parsed.data : null;
}

export function isSessionDraftMessageCandidate(value: Draft.SessionDraftStoredValue): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === Draft.SESSION_DRAFT_RUNTIME_MESSAGE_TYPE
  );
}

export async function handleSessionDraftMessage(
  store: SessionDraftMessageStore,
  rawMessage: Draft.SessionDraftStoredValue,
  sender: MessageSenderInfo,
  resolveOwner: (
    sender: MessageSenderInfo
  ) => Promise<Draft.SessionDraftTrustedOwnerContext | null> = (value) =>
    Promise.resolve(trustedSessionDraftOwner(value))
): Promise<SessionDraftMessageResult | undefined> {
  if (!isSessionDraftMessageCandidate(rawMessage)) return undefined;

  const parsed = Draft.SessionDraftRuntimeMessageSchema.safeParse(rawMessage);
  if (!parsed.success) throw new Error('SESSION_DRAFT_REQUEST_INVALID');
  const request = parsed.data.request;

  if (request.operation === 'readExact') return store.readExact(request);
  if (request.operation === 'list') return store.list(request);
  if (request.operation === 'prune') {
    const result = await store.prune(request);
    if (result.outcome === 'pruned' && typeof caches !== 'undefined') {
      await import('../services/notebookImageCache')
        .then(({ pruneNotebookImages }) => pruneNotebookImages(store))
        .catch(() => undefined);
    }
    return result;
  }

  const owner = await resolveOwner(sender);
  if (!owner) return { outcome: 'conflict', code: 'OWNER_CONTEXT_INVALID' };
  if (request.operation === 'save') return store.save(request, owner, sender.documentId);
  if (request.operation === 'finalizeExact')
    return store.finalizeExact(request, owner, sender.documentId);
  if (request.operation === 'removeExact')
    return store.removeExact(request, owner, sender.documentId);
  if (request.operation === 'renewLease')
    return store.renewLease(request, owner, sender.documentId);
  if (request.operation === 'releaseLease')
    return store.releaseLease(request, owner, sender.documentId);
  if (request.operation === 'migrateLegacyVideoCapture') {
    return store.migrateLegacyVideoCapture(request, owner, sender.url, sender.documentId);
  }
  return store.selectAndClaim(request, owner, sender.documentId);
}
