import type {
  SessionDraftStoragePolicy,
  SessionDraftTerminalStatus,
  VideoSessionDraftEnvelope
} from '@shared/sessionDrafts';
import type { ContentExportDestinationState } from '../shared/exportDestinationState';
import type { StorageAreaService } from '../../platform/interfaces/storage';
import type { UsageEventParamMap } from '../../shared/types/analytics';
import type { VideoCaptureMutationTransaction } from './videoCaptureMutationTypes';
import type { VideoSessionState } from './sessionState';
import type { VideoHintState } from './videoHintManager';
import type { VideoScreenshotCacheRepository } from '../../shared/videoScreenshotCache/contracts';
import type { SessionDraftLeaseOwnerRegistry } from '../sessionDrafts/sessionDraftLeaseOwnerRegistry';

export interface VideoSessionDraftDomPort {
  readCommentDrafts(): Record<string, string>;
  setCommentDrafts(drafts: Record<string, string>): void;
}

export interface VideoSessionDraftCleanupState {
  isCleaningUp: boolean;
  shouldTrackSavingState: boolean;
}

export type ReadVideoSessionDraftCleanupState = () => VideoSessionDraftCleanupState;

export interface VideoSessionDraftControllerOptions {
  getMessages?: () => import('./sessionMessages').VideoSessionMessages;
  doc: Document;
  state: VideoSessionState;
  destinationState: Pick<ContentExportDestinationState, 'metadata' | 'applyMetadata'>;
  storageArea: StorageAreaService;
  sessionDraftStoragePolicy?: SessionDraftStoragePolicy;
  leaseOwnerRegistry?: SessionDraftLeaseOwnerRegistry;
  initialClaimedDraft?: VideoSessionDraftEnvelope;
  screenshotCache?:
    | (Pick<VideoScreenshotCacheRepository, 'load' | 'removeMany'> &
        Partial<Pick<VideoScreenshotCacheRepository, 'save'>>)
    | undefined;
  dom: VideoSessionDraftDomPort;
  trackDraftRestoreEvent?:
    | ((params: UsageEventParamMap['video_draft_restored']) => void | Promise<void>)
    | undefined;
  onScreenshotHydrationStart?: (() => void) | undefined;
  onScreenshotHydrationChange?: (() => void) | undefined;
  onScreenshotHydrationSettled?:
    | ((result: {
        isCurrent: boolean;
        hydratedCount: number;
        invalidRefCount: number;
        staleRefCount: number;
        failedCount: number;
      }) => void)
    | undefined;
  readCleanupState: ReadVideoSessionDraftCleanupState;
}

export interface VideoSessionDraftRuntimePort {
  syncCommentDrafts(): Record<string, string>;
  scheduleSave(): Promise<void>;
  flushNow(status?: 'active' | 'restorable'): Promise<VideoHintState | null>;
  remove(): Promise<void>;
  finalizeTerminal(status: SessionDraftTerminalStatus, source?: 'button'): Promise<boolean>;
}

export interface VideoSessionPlaybackEditLeasePort {
  begin(captureId: string): void;
  release(captureId: string, restorePlayback: boolean): void;
  reset(): void;
}

export interface VideoSessionScreenshotsPort {
  prepareRequested(captureId: string): void | Promise<void>;
}

export interface VideoSessionMutationPort {
  runCaptureMutation<Result>(
    transaction: VideoCaptureMutationTransaction<Result>
  ): Promise<boolean>;
  hasPendingMutations(): boolean;
}
