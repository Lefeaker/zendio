import * as Draft from '../../shared/sessionDrafts';
type LegacySessionDraftEnvelope = Draft.SessionDraftClientEnvelope;
export function requestId(operation: string): string {
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${operation}-${suffix}`;
}

export function compositeRequestId(
  operation: 'release' | 'finalize' | 'recreate',
  primary: string
) {
  const digestKey = Draft.createSessionDraftPageKey(
    'reader',
    `https://request-id.invalid/${encodeURIComponent(primary)}`
  );
  return `${operation}-${digestKey}`;
}

export function exactKey(envelope: LegacySessionDraftEnvelope): string {
  return Draft.createSessionDraftStorageKey({
    mode: envelope.mode,
    pageKey: Draft.createSessionDraftPageKey(envelope.mode, envelope.pageUrl),
    draftId: envelope.draftId
  });
}

export function asLegacyEnvelope(envelope: Draft.SessionDraftRecord): LegacySessionDraftEnvelope {
  return envelope as unknown as LegacySessionDraftEnvelope;
}

export function conflictError(result: { outcome: string; code?: string }): Error {
  return new Error(result.code ?? `SESSION_DRAFT_${result.outcome.toUpperCase()}`);
}
