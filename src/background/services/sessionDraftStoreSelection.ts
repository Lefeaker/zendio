import {
  createProbeTarget,
  type SessionDraftSelectionCandidate
} from './sessionDraftOwnerLivenessProbe';
import * as Draft from '../../shared/sessionDrafts';
import { SESSION_DRAFT_INDEX_KEY } from '../../shared/sessionDrafts/keys';
import {
  selectSessionDraftRetentionRemovals,
  type SessionDraftRetentionPolicy
} from '../../shared/sessionDrafts/retentionPolicy';
import type {
  SessionDraftCommitPreparation,
  SessionDraftIndexEntry
} from '../../shared/sessionDrafts/types';
import type { SessionDraftPruneRequest } from '../../shared/sessionDrafts/messages';
import {
  type SessionDraftMutationCommitInput,
  type SessionDraftStorageCommit
} from './sessionDraftStoreMutations';

export type {
  SessionDraftSelectionCandidate,
  SessionDraftMutationCommitInput,
  SessionDraftStorageCommit
};

export function validateSessionDraftEnvelope(
  envelope: Draft.SessionDraftEnvelope,
  maxBytes: number
): Draft.SessionDraftTransitionResult {
  const parsed = Draft.SessionDraftEnvelopeSchema.safeParse(envelope);
  const tooLarge =
    parsed.success ||
    parsed.error.issues.some((issue) => issue.message === 'SESSION_DRAFT_PAYLOAD_TOO_LARGE');
  if (!parsed.success)
    return { outcome: 'conflict', code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'STORAGE_FAILURE' };
  if (Draft.measureSessionDraftValueBytes(parsed.data) > maxBytes)
    return { outcome: 'conflict', code: 'PAYLOAD_TOO_LARGE' };
  return { outcome: 'success', envelope: parsed.data };
}

export function prepareSessionDraftPrune(input: {
  entries: readonly SessionDraftIndexEntry[];
  invalidRemovedCount: number;
  request: SessionDraftPruneRequest;
  now: number;
  policy: SessionDraftRetentionPolicy;
  maxEntries: number;
}): Extract<SessionDraftCommitPreparation, { outcome: 'prepared' }> {
  const plan = selectSessionDraftRetentionRemovals(
    input.entries,
    input.now,
    input.policy,
    input.maxEntries
  );
  const removedCount = plan.removed.length + input.invalidRemovedCount;
  return {
    outcome: 'prepared',
    plan: {
      receipt: {
        requestId: input.request.requestId,
        operation: 'prune',
        key: SESSION_DRAFT_INDEX_KEY,
        outcome: 'pruned',
        removedCount
      },
      entries: plan.retained,
      removedKeys: plan.removed.map((entry) => entry.key)
    }
  };
}

export interface SessionDraftSelectionDependencies {
  now: () => number;
  ownerLivenessProbe: Draft.SessionDraftOwnerLivenessProbe;
  rereadExact: (key: string) => Promise<Draft.SessionDraftRecord | undefined>;
}
export interface SessionDraftSelectionInput {
  mode: Draft.SessionDraftMode;
  pageUrl: string;
  owner: Draft.SessionDraftTrustedOwnerContext;
  candidates: readonly SessionDraftSelectionCandidate[];
  invalidRemovedCount?: number;
  retentionPolicy?: Partial<Draft.SessionDraftRetentionPolicy>;
}
export interface SessionDraftClaimPlanInput extends SessionDraftSelectionInput {
  entries: readonly Draft.SessionDraftIndexEntry[];
  maxEntries?: number;
}
type SessionDraftSelectionConflictCode = Extract<
  Draft.SessionDraftConflictCode,
  'OWNER_CONTEXT_INVALID' | 'OWNER_ACTIVE' | 'OWNER_LIVENESS_UNAVAILABLE' | 'RECORD_CHANGED'
>;
export type SessionDraftSelectionDecision =
  | {
      outcome: 'selected';
      key: string;
      record: Draft.SessionDraftRecord;
      selectionReason: Draft.SessionDraftSelectionReason;
      invalidRemovedCount: number;
    }
  | { outcome: 'none'; invalidRemovedCount: 0 }
  | { outcome: 'invalid_removed'; invalidRemovedCount: number }
  | { outcome: 'conflict'; code: SessionDraftSelectionConflictCode };

function emptyDecision(invalidRemovedCount: number): SessionDraftSelectionDecision {
  return invalidRemovedCount > 0
    ? { outcome: 'invalid_removed', invalidRemovedCount }
    : { outcome: 'none', invalidRemovedCount: 0 };
}

async function recheckCandidate(
  candidate: SessionDraftSelectionCandidate,
  selectionReason: Draft.SessionDraftSelectionReason,
  invalidRemovedCount: number,
  rereadExact: SessionDraftSelectionDependencies['rereadExact']
): Promise<SessionDraftSelectionDecision> {
  const current = await rereadExact(candidate.key);
  if (
    !current ||
    current.schemaVersion !== candidate.record.schemaVersion ||
    current.revision !== candidate.record.revision ||
    JSON.stringify(current) !== JSON.stringify(candidate.record)
  )
    return { outcome: 'conflict', code: 'RECORD_CHANGED' };
  return {
    outcome: 'selected',
    key: candidate.key,
    record: current,
    selectionReason,
    invalidRemovedCount
  };
}

export async function selectSessionDraftClaimCandidate(
  input: SessionDraftSelectionInput,
  dependencies: SessionDraftSelectionDependencies,
  now = dependencies.now()
): Promise<SessionDraftSelectionDecision> {
  if (!Draft.SessionDraftTrustedOwnerContextSchema.safeParse(input.owner).success)
    return { outcome: 'conflict', code: 'OWNER_CONTEXT_INVALID' };
  const policy = Draft.normalizeSessionDraftRetentionPolicy(input.retentionPolicy);
  const invalidRemovedCount = Math.max(0, input.invalidRemovedCount ?? 0);
  // Partition once. Never bypass a conflict on the exact address to take
  // another part's draft, even when the other draft is newer.
  const exact: SessionDraftSelectionCandidate[] = [];
  const related: SessionDraftSelectionCandidate[] = [];
  for (const candidate of input.candidates) {
    const { key, record } = candidate;
    if (!Draft.matchesSessionDraftStorageRecord(key, record)) continue;
    const match = Draft.sessionDraftRestoreMatch(record, input);
    if (!match || !(Draft.getSessionDraftEffectiveExpiresAt(record, policy) > now)) continue;
    (match === 'exact' ? exact : related).push(candidate);
  }
  for (const tier of [exact, related]) {
    if (!tier.length) continue;
    tier.sort(
      (left, right) =>
        right.record.updatedAt - left.record.updatedAt ||
        Draft.compareSessionDraftText(left.key, right.key)
    );
    const decision = await selectForAddress(tier, dependencies, now, invalidRemovedCount);
    if (decision.outcome !== 'none' && decision.outcome !== 'invalid_removed') return decision;
  }
  return emptyDecision(invalidRemovedCount);
}

async function selectForAddress(
  candidates: SessionDraftSelectionCandidate[],
  dependencies: SessionDraftSelectionDependencies,
  now: number,
  invalidRemovedCount: number
): Promise<SessionDraftSelectionDecision> {
  const restorable = candidates.find((candidate) => candidate.record.status === 'restorable');
  if (restorable)
    return recheckCandidate(
      restorable,
      'restorable',
      invalidRemovedCount,
      dependencies.rereadExact
    );
  const candidate = candidates.find(
    ({ record }) =>
      record.status === 'active' &&
      (record.schemaVersion === 1 ||
        Boolean(
          record.lease &&
          (record.lease.leaseExpiresAt <= now ||
            Draft.getSessionDraftLeaseDocumentId(record.lease.leaseId))
        ))
  );
  if (!candidate) return emptyDecision(invalidRemovedCount);
  const target = createProbeTarget(candidate, now);
  if (!target) return { outcome: 'conflict', code: 'OWNER_LIVENESS_UNAVAILABLE' };
  let ownerState: 'active' | 'inactive';
  try {
    ownerState = await dependencies.ownerLivenessProbe(target);
  } catch {
    return { outcome: 'conflict', code: 'OWNER_LIVENESS_UNAVAILABLE' };
  }
  if (ownerState !== 'inactive') return { outcome: 'conflict', code: 'OWNER_ACTIVE' };
  return recheckCandidate(
    candidate,
    // Keep the existing receipt tag for both timed-out and positively revoked lease ownership.
    target.kind === 'legacy-v1' ? 'legacy_owner_inactive' : 'expired_owner_inactive',
    invalidRemovedCount,
    dependencies.rereadExact
  );
}

export async function planAndSelectSessionDraftClaim(
  input: SessionDraftClaimPlanInput,
  dependencies: SessionDraftSelectionDependencies
) {
  const now = dependencies.now();
  const plan = Draft.selectSessionDraftRetentionRemovals(
    input.entries,
    now,
    Draft.normalizeSessionDraftRetentionPolicy(input.retentionPolicy),
    input.maxEntries
  );
  const retainedKeys = new Set(plan.retained.map((entry) => entry.key));
  const decision = await selectSessionDraftClaimCandidate(
    { ...input, candidates: input.candidates.filter((entry) => retainedKeys.has(entry.key)) },
    dependencies,
    now
  );
  return { plan, decision };
}
