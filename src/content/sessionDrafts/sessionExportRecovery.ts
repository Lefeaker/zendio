import type {
  SessionExportAttempt,
  SessionExportRecoveryAction
} from '../../shared/sessionDrafts/exportAttempt';
import {
  createClipSaveFailure,
  preserveClipAttachmentProgress,
  type ClipSaveFailure
} from '../../shared/types/clipResult';
import type { FailureCategory } from '../../shared/types/analytics';

/** Only read the live snapshot for an explicit continuation or a saved receipt. */
export function decideSessionExportRecovery(
  attempt: SessionExportAttempt,
  action: SessionExportRecoveryAction | undefined,
  snapshotId: () => string,
  hasSource: () => boolean
) {
  if (action === 'continue') {
    const progress = attempt.attachmentProgress;
    return progress && !progress.blocked && hasSource() && snapshotId() === attempt.snapshotId
      ? 'continue'
      : 'unavailable';
  }
  if (action === 'save-again') return 'save-again';
  if (action === 'confirm-saved' || attempt.outcome === 'saved') {
    return snapshotId() === attempt.snapshotId ? 'confirmed' : 'changed';
  }
  return 'prompt';
}

interface ExportFailureInput {
  result: ClipSaveFailure | undefined;
  category: FailureCategory;
  writeRequested: boolean;
  continuation: SessionExportAttempt | undefined;
  state: {
    readonly exportAttempt: SessionExportAttempt | undefined;
    readonly exportDispatched: boolean;
  };
}

/** Before dispatch the original prefix is retryable. Afterwards only a fresh receipt
 * can replace the blocked prefix persisted with the in-flight intent. */
export function resolveSessionExportFailure({
  result,
  category,
  writeRequested,
  continuation,
  state
}: ExportFailureInput) {
  const attempt = state.exportAttempt;
  const failure = preserveClipAttachmentProgress(
    result ?? createClipSaveFailure(writeRequested ? 'unknown' : 'failed', category),
    continuation ? (writeRequested ? attempt : continuation)?.attachmentProgress : undefined
  );
  const progress = failure.attachmentProgress;
  if (progress && attempt) {
    return {
      failure,
      update: {
        attempt: { ...attempt, attachmentProgress: progress },
        discardPayload: Boolean(progress.blocked)
      }
    };
  }
  if (!state.exportDispatched && failure.outcome === 'failed' && !progress)
    return { failure, update: { attempt: undefined, discardPayload: true } };
  return { failure, update: undefined };
}
