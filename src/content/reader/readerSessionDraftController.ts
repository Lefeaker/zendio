import {
  bindReaderSessionDraftLifecycle,
  discardReaderSessionDraftCandidate,
  loadLatestReaderSessionDraftResult,
  type LoadedReaderSessionDraft,
  type LoadedReaderSessionDraftResult
} from './sessionDrafts';
import {
  buildReaderSessionDraftState,
  hasPersistableReaderSessionDraftContent
} from './sessionDraftPayload';
import {
  createSessionDraftPersister,
  createSessionDraftTerminalState,
  createSessionDraftRepository,
  type SessionDraftPersister
} from '../sessionDrafts';
import {
  finalizeReaderSessionTerminalDraft,
  flushReaderSessionDraftForRestore
} from './readerSessionDraftTerminalFinalizer';
import {
  hasPersistedSessionDraftRevision,
  type ReaderSessionDraftEnvelope,
  type SessionDraftStatus,
  type SessionDraftTerminalStatus,
  type SessionDraftEnvelope as PersistedSessionDraftEnvelope
} from '@shared/sessionDrafts';
import { assertSessionDraftRestorePage } from '../sessionDrafts/sessionDraftClientState';
import { createSessionDraftLeaseLifecycle } from '../sessionDrafts/sessionDraftTabContext';
import type {
  ReaderSessionDraftControllerOptions,
  ReaderSessionDraftIdentity
} from './sessionTypes';
export class ReaderSessionDraftController {
  private readonly repository: ReturnType<typeof createSessionDraftRepository>;
  private readonly persister: SessionDraftPersister;
  private readonly terminalState = createSessionDraftTerminalState();
  private draftId: string | null = null;
  private draftCreatedAt: number | null = null;
  private draftStorageKey: string | null = null;
  private readonly leaseLifecycle: ReturnType<typeof createSessionDraftLeaseLifecycle>;
  private removeLifecycleListeners: (() => void) | null = null;
  private initialClaimedDraft: ReaderSessionDraftEnvelope | undefined;
  constructor(private readonly options: ReaderSessionDraftControllerOptions) {
    assertSessionDraftRestorePage(options.initialClaimedDraft, options.doc.location.href);
    assertSessionDraftRestorePage(options.initialClaimedDraft, options.pageUrl);
    this.initialClaimedDraft = options.initialClaimedDraft;
    this.repository = createSessionDraftRepository(this.options.sendMessage, {
      retentionPolicy: this.options.retentionPolicy
    });
    this.leaseLifecycle = createSessionDraftLeaseLifecycle({
      mode: 'reader',
      repository: this.repository,
      ...(options.leaseOwnerRegistry ? { registry: options.leaseOwnerRegistry } : {}),
      warningPrefix: '[ReaderSession]',
      onAccepted: (_envelope, key) => {
        this.draftStorageKey = key;
      }
    });
    if (options.initialClaimedDraft) {
      if (!hasPersistedSessionDraftRevision(options.initialClaimedDraft)) {
        throw new Error('SESSION_DRAFT_REVISION_INVALID');
      }
      this.repository.adoptClaimed(options.initialClaimedDraft as PersistedSessionDraftEnvelope);
      this.leaseLifecycle.accept(options.initialClaimedDraft);
    }
    this.persister = createSessionDraftPersister<
      ReaderSessionDraftEnvelope,
      PersistedSessionDraftEnvelope
    >({
      repository: this.repository,
      buildEnvelope: () => this.buildEnvelope('active'),
      removeEmpty: () => this.clearPersistedDraft(),
      onPersistedEnvelope: this.leaseLifecycle.accept
    });
  }

  get isTerminalPending(): boolean {
    return this.terminalState.targets !== null;
  }
  suspend(): void {
    this.leaseLifecycle.clear();
    this.removeLifecycleListeners?.();
    void this.persister.dispose().catch(() => undefined);
  }
  get identity(): ReaderSessionDraftIdentity {
    return {
      draftId: this.draftId,
      draftCreatedAt: this.draftCreatedAt,
      draftStorageKey: this.draftStorageKey
    };
  }

  loadLatestResult(): Promise<LoadedReaderSessionDraftResult> {
    const initialClaimedDraft = this.initialClaimedDraft;
    this.initialClaimedDraft = undefined;
    return loadLatestReaderSessionDraftResult(
      this.repository,
      this.options.pageUrl,
      initialClaimedDraft
    );
  }

  claimLoadedDraft(draft: LoadedReaderSessionDraft): void {
    this.draftId = draft.envelope.draftId;
    this.draftCreatedAt = draft.envelope.createdAt;
    this.draftStorageKey = draft.storageKey;
    if (!hasPersistedSessionDraftRevision(draft.envelope)) {
      throw new Error('SESSION_DRAFT_REVISION_INVALID');
    }
    this.leaseLifecycle.accept(draft.envelope);
  }

  buildEnvelope(status: SessionDraftStatus): ReaderSessionDraftEnvelope | null {
    const destination = this.options.getDestinationMetadata();
    const state = buildReaderSessionDraftState({
      draftId: this.draftId,
      createdAt: this.draftCreatedAt,
      pageUrl: this.options.pageUrl,
      pageTitle: this.options.getPageTitle(),
      ...this.options.getNotebook?.(),
      highlights: this.options.getHighlights(),
      commentDrafts: this.options.getCommentDrafts(),
      ...(this.options.getExportAttempt?.()
        ? { exportAttempt: this.options.getExportAttempt?.() }
        : {}),
      status,
      ...(this.options.retentionPolicy ? { retentionPolicy: this.options.retentionPolicy } : {}),
      ...(destination ? { destination } : {})
    });
    if (!state) return null;
    this.draftId = state.draftId;
    this.draftCreatedAt = state.createdAt;
    this.draftStorageKey = state.storageKey;
    return state.envelope;
  }

  async persistMutation(): Promise<void> {
    if (this.terminalState.targets !== null) throw new Error('SESSION_DRAFT_TERMINAL_PENDING');
    if (!this.hasPersistableDraftContent()) {
      await Promise.all([this.persister.scheduleSave(), this.persister.flushNow()]);
      return;
    }

    await this.persister.scheduleSave();
  }

  async persistMutationNow(): Promise<void> {
    const pending = this.persistMutation();
    try {
      await this.persister.flushNow();
      await pending;
    } catch (error) {
      await pending.catch(() => undefined);
      throw error;
    }
  }

  queuePersistence(): void {
    void this.persistMutation().catch((error) => {
      console.warn('[ReaderSession] Failed to persist session draft:', error);
    });
  }

  autosaveCommentDraftMutation(): void {
    void this.persistMutation().catch((error) => {
      console.warn('[ReaderSession] Failed to persist session draft:', error);
      this.options.onPersistenceFailure(error instanceof Error ? error : undefined);
    });
  }

  async finalizeTerminalDraft(
    status: SessionDraftTerminalStatus,
    source?: 'button'
  ): Promise<boolean> {
    this.leaseLifecycle.stop(true);
    const finalized = await finalizeReaderSessionTerminalDraft({
      discardRejected: source === 'button',
      status,
      currentDraftStorageKey: this.draftStorageKey,
      state: this.terminalState,
      repository: this.repository,
      persister: this.persister,
      buildCurrentEnvelope: (nextStatus) => this.buildEnvelope(nextStatus),
      applyTerminalIdentity: ({ draftId, draftCreatedAt, draftStorageKey }) => {
        this.draftId = draftId;
        this.draftCreatedAt = draftCreatedAt;
        this.draftStorageKey = draftStorageKey;
      }
    });
    if (finalized.outcome === 'completed') {
      this.leaseLifecycle.clear();
    } else if (
      finalized.latestCommittedEnvelope?.lease &&
      finalized.latestCommittedEnvelope.mode === 'reader'
    ) {
      this.leaseLifecycle.accept(finalized.latestCommittedEnvelope);
    } else if (this.leaseLifecycle.current?.lease) {
      this.leaseLifecycle.accept(this.leaseLifecycle.current);
    }
    return finalized.outcome === 'completed';
  }

  async clearPersistedDraft(): Promise<void> {
    if (!this.draftStorageKey) return;

    const draftStorageKey = this.draftStorageKey;
    await this.repository.remove({ key: draftStorageKey });
    if (this.draftStorageKey === draftStorageKey) {
      this.clearIdentity();
    }
  }

  async discardStoredDraftCandidate(storageKey: string): Promise<void> {
    await discardReaderSessionDraftCandidate(this.repository, storageKey);
    if (this.draftStorageKey === storageKey) this.clearIdentity();
  }

  bindLifecycleListeners(): void {
    if (this.removeLifecycleListeners) return;

    const removeListeners = bindReaderSessionDraftLifecycle(this.options.doc, () =>
      this.flushForRestore()
    );
    this.removeLifecycleListeners = () => {
      removeListeners();
      this.removeLifecycleListeners = null;
    };
  }

  async flushForRestore(): Promise<void> {
    await flushReaderSessionDraftForRestore({
      persister: this.persister,
      repository: this.repository,
      buildRestorableEnvelope: () => this.buildEnvelope('restorable'),
      handoff: () => {
        if (this.isTerminalPending || this.options.getExportAttempt?.()) return;
        return this.persister.handoffPending?.((id) => {
          const latest = this.buildEnvelope('restorable');
          if (latest)
            return this.repository
              .releaseAfterSave(id, latest)
              ?.then((saved) => void this.leaseLifecycle.accept(saved));
        }, false);
      },
      releasePersistedLease: this.leaseLifecycle.release,
      clearPersistedDraft: () => this.clearPersistedDraft()
    });
  }

  async dispose(): Promise<void> {
    this.removeLifecycleListeners?.();
    try {
      await this.persister.dispose();
      await this.leaseLifecycle.release();
    } catch (error) {
      console.warn('[ReaderSession] Failed to dispose session draft persister:', error);
    }
  }

  private hasPersistableDraftContent(): boolean {
    return hasPersistableReaderSessionDraftContent(
      this.options.getHighlights(),
      this.options.getCommentDrafts(),
      this.options.getNotebook?.()
    );
  }

  private clearIdentity(): void {
    this.leaseLifecycle.clear();
    this.draftId = null;
    this.draftCreatedAt = null;
    this.draftStorageKey = null;
  }
}
