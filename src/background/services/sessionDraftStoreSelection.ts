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
  selectSessionDraftCandidate,
  type SessionDraftSelectionDecision,
  type SessionDraftSelectionDependencies,
  type SessionDraftSelectionInput
} from './sessionDraftOwnerLivenessProbe';
export { planAndSelectSessionDraftClaim } from './sessionDraftOwnerLivenessProbe';
import {
  type SessionDraftMutationCommitInput,
  type SessionDraftStorageCommit
} from './sessionDraftStoreMutations';

export type {
  SessionDraftClaimPlanInput,
  SessionDraftSelectionCandidate,
  SessionDraftSelectionDecision,
  SessionDraftSelectionDependencies,
  SessionDraftSelectionInput
} from './sessionDraftOwnerLivenessProbe';
export type { SessionDraftMutationCommitInput, SessionDraftStorageCommit };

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

export function selectSessionDraftClaimCandidate(
  input: SessionDraftSelectionInput,
  dependencies: SessionDraftSelectionDependencies
): Promise<SessionDraftSelectionDecision> {
  return selectSessionDraftCandidate(input, dependencies);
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
