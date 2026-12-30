import type { ExportDestinationMetadata } from '@shared/exportDestination';
import type { ClipPromptGateway } from '../clipper/application/clipPromptGateway';
import type { SessionDraftTerminalStatus } from '@shared/sessionDrafts';
import type { SessionMutationTransaction } from '../sessionDrafts';
import type { ReaderPanelCoordinator } from './panelCoordinator';
import type { ReaderHighlightManager } from './services/highlightManager';
import type { ReaderSessionLifecycle } from './sessionLifecycle';
import type { ReaderSessionDependencies } from './sessionTypes';
import type { ReaderSessionState } from './sessionState';
import type { SessionExportRecoveryAction } from '../../shared/sessionDrafts/exportAttempt';
export interface ReaderSessionOperationContext {
  session: object;
  doc: Document;
  url: string;
  isOriginalDocument?: () => boolean;
  clipPrompt?: ClipPromptGateway;
  state: ReaderSessionState;
  highlightManager: ReaderHighlightManager;
  panelCoordinator: ReaderPanelCoordinator;
  lifecycle: ReaderSessionLifecycle;
  dependencies: ReaderSessionDependencies;
  getExportDestinationMetadata?: () => ExportDestinationMetadata | undefined;
  refreshDestinationPreview?: () => Promise<void>;
  requireExportTarget?: () => Promise<
    | { label: string; path: string; dispatchDestination?: ExportDestinationMetadata | undefined }
    | undefined
  >;
  persistDraftMutation?: () => Promise<void>;
  persistExportAttempt?: () => Promise<void>;
  resumeExport?: (action: SessionExportRecoveryAction) => void;
  disposeDraftPersistence?: () => Promise<void>;
  clearPersistedDraft?: () => Promise<void>;
  finalizeTerminalDraft?: (
    status: SessionDraftTerminalStatus,
    source?: 'button'
  ) => Promise<boolean>;
  runDraftMutation?: <Result>(
    transaction: SessionMutationTransaction<Result, void>
  ) => Promise<boolean>;
}
