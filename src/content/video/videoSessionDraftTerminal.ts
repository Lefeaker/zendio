import { sessionExportSnapshotId } from '@shared/sessionDrafts/exportAttempt';
import { DraftPayloadRejected } from '../sessionDrafts/sessionDraftPersister';
import type {
  SessionDraftStatus,
  SessionDraftTerminalStatus,
  VideoSessionDraftEnvelope
} from '@shared/sessionDrafts';
import { finalizeTerminalSessionDraft, type SessionDraftTerminalState } from '../sessionDrafts';
import type { SessionDraftMessageRepository } from '../sessionDrafts/sessionDraftRepository';

export interface BuildVideoSessionDraftEnvelopeOptions {
  status?: SessionDraftStatus;
  allowEmpty?: boolean;
}

export async function finalizeVideoSessionTerminalDraft(args: {
  status: SessionDraftTerminalStatus;
  state?: SessionDraftTerminalState;
  repository: Pick<SessionDraftMessageRepository, 'readExact' | 'finalizeExact' | 'removeExact'>;
  buildEnvelope: (
    options?: BuildVideoSessionDraftEnvelopeOptions
  ) => VideoSessionDraftEnvelope | null;
  flushPendingDraft: () => Promise<void>;
  ownsCurrent?: () => boolean;
  cleanupTerminalDrafts: () => Promise<void>;
}) {
  let omitUncommitted = false;
  return finalizeTerminalSessionDraft<VideoSessionDraftEnvelope>({
    repository: args.repository,
    state: args.state,
    flushPendingDraft: async () => {
      try {
        await args.flushPendingDraft();
      } catch (error) {
        if (
          args.status !== 'discarded' ||
          !args.ownsCurrent ||
          !(error instanceof DraftPayloadRejected)
        )
          throw error;
        omitUncommitted = !args.ownsCurrent();
      }
    },
    buildTerminalEnvelopes: () => {
      const currentEnvelope = args.buildEnvelope({ status: args.status, allowEmpty: true });
      return currentEnvelope && !omitUncommitted ? [currentEnvelope] : [];
    },
    cleanupTerminalDrafts: args.cleanupTerminalDrafts,
    onSaveError: (error) => {
      console.warn('[VideoSession] Failed to finalize terminal session draft:', error);
    },
    onFlushError: (error) => {
      console.warn('[VideoSession] Failed to flush pending terminal session draft:', error);
    },
    onCleanupError: (error) => {
      console.warn(
        '[VideoSession] Failed to remove terminal session draft after finalization:',
        error
      );
    }
  });
}

function confirmedExportKey(draft: VideoSessionDraftEnvelope | null) {
  if (draft?.payload.exportAttempt?.outcome !== 'saved') return;
  return sessionExportSnapshotId([draft.draftId, draft.pageUrl, draft.pageTitle, draft.payload]);
}

// Only the exact active revision acknowledging the exported body can
// replace a redundant flush. Finalization still verifies the stored draft.
export function trackConfirmedVideoExport(repository: Pick<SessionDraftMessageRepository, 'save'>) {
  let confirmed: { signature: string; revision: number } | undefined;
  return {
    async save(draft: VideoSessionDraftEnvelope, options?: { requestId?: string }) {
      const signature = confirmedExportKey(draft);
      const saved = await repository.save(draft, options);
      confirmed =
        signature && saved.status === 'active'
          ? { signature, revision: saved.revision }
          : undefined;
      return saved;
    },
    matches(revision: number | undefined, build: () => VideoSessionDraftEnvelope | null) {
      return (
        !!confirmed &&
        confirmed.revision === revision &&
        confirmed.signature === confirmedExportKey(build())
      );
    }
  };
}
