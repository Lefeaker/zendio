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

export function exactKey(
  envelope: Pick<LegacySessionDraftEnvelope, 'mode' | 'pageUrl' | 'draftId'>
): string {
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

// randomUUID is unavailable in some non-secure browsing contexts. Keep the
// same v4 identity using the browser's strong random source in those frames.
export function saveRequestId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (!globalThis.crypto?.getRandomValues) return requestId('save');
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join('-');
}
