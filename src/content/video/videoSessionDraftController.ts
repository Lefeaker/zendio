import { sessionExportSnapshotId } from '@shared/sessionDrafts/exportAttempt';
import { unpackLargeComments } from '../sessionDrafts/largeComments';
import { applyRestoredVideoDraft } from './videoSessionDraftRestore';
import { DraftPayloadRejected } from '../sessionDrafts/sessionDraftPersister';
import { createFeatureTimer } from '../../shared/analytics';
import {
  createSessionDraftPersister,
  createSessionDraftTerminalState,
  createSessionDraftRepository,
  settleSessionDraftPersister,
  type SessionDraftPersister
} from '../sessionDrafts';
import {
  createVideoSessionDraftId,
  createVideoSessionDraftStorageKey,
  hydrateVideoSessionDraft,
  pickVideoSessionDraftCandidate,
  type VideoSessionDraftPayloadShape
} from './sessionDrafts';
import type {
  VideoSessionDraftControllerOptions,
  VideoSessionDraftRuntimePort
} from './videoSessionRuntimePorts';
import {
  createLegacyVideoMigrationRequestId,
  flushVideoSessionDraftPersister,
  persistLegacyVideoCaptureMigration,
  type LoadedStoredVideoCaptureData
} from './captureStorage';
import type { VideoHintState } from './videoHintManager';
import {
  bindVideoSessionDraftPersistence,
  buildVideoDraftEnvelopeFromRuntime,
  buildVideoDraftRestoreTelemetryParams,
  flushVideoSessionDraftNow,
  readVideoDraftRestoreTelemetryCaptures,
  scheduleVideoDraftScreenshotHydration,
  syncVideoSessionCommentDraftsFromDom,
  trackVideoDraftRestoreEvent
} from './videoSessionDraftSync';
import {
  cleanupVideoDraftTerminalArtifacts,
  createVideoSessionDraftScreenshotCacheMaintenance
} from './videoSessionDraftScreenshotCache';
import { finalizeVideoSessionTerminalDraft } from './videoSessionDraftTerminal';
import {
  hasPersistedSessionDraftRevision,
  SessionDraftEnvelopeSchema,
  type SessionDraftSelectAndClaimResult,
  type SessionDraftStatus,
  type SessionDraftTerminalStatus,
  type VideoSessionDraftEnvelope,
  type SessionDraftEnvelope as PersistedSessionDraftEnvelope
} from '@shared/sessionDrafts';
import { assertSessionDraftRestorePage } from '../sessionDrafts/sessionDraftClientState';
import { createSessionDraftLeaseLifecycle } from '../sessionDrafts/sessionDraftTabContext';
function confirmedExportKey(draft: VideoSessionDraftEnvelope | null) {
  if (draft?.payload.exportAttempt?.outcome !== 'saved') return;
  return sessionExportSnapshotId([draft.draftId, draft.pageUrl, draft.pageTitle, draft.payload]);
}

export class VideoSessionDraftController implements VideoSessionDraftRuntimePort {
  private readonly draftRepository = createSessionDraftRepository(this.options.storageArea, {
    retentionPolicy: this.options.sessionDraftStoragePolicy?.retentionPolicy
  });
  private readonly terminalState = createSessionDraftTerminalState();
  private draftId = createVideoSessionDraftId();
  private readonly draftPersister: SessionDraftPersister;
  private confirmedExport: { signature: string; revision: number } | undefined;
  private readonly screenshotCacheMaintenance = createVideoSessionDraftScreenshotCacheMaintenance(
    this.options.screenshotCache
  );
  private activeDraftPageUrl: string;
  private pendingDraftStatus: SessionDraftStatus = 'active';
  private legacyMigration: LoadedStoredVideoCaptureData['migration'] | null = null;
  private legacyMigrationRequestId: string | null = null;
  private stopDraftPersistence: (() => void) | null = null;
  private screenshotHydrationGeneration = 0;
  private readonly leaseLifecycle = createSessionDraftLeaseLifecycle({
    mode: 'video',
    repository: this.draftRepository,
    ...(this.options.leaseOwnerRegistry ? { registry: this.options.leaseOwnerRegistry } : {}),
    warningPrefix: '[VideoSession]',
    onAccepted: () => undefined
  });
  private initialClaimedDraft: PersistedSessionDraftEnvelope | undefined;
  constructor(private readonly options: VideoSessionDraftControllerOptions) {
    this.activeDraftPageUrl = this.options.doc.location.href;
    assertSessionDraftRestorePage(options.initialClaimedDraft, this.activeDraftPageUrl);
    if (options.initialClaimedDraft) {
      if (!hasPersistedSessionDraftRevision(options.initialClaimedDraft)) {
        throw new Error('SESSION_DRAFT_REVISION_INVALID');
      }
      const draft = SessionDraftEnvelopeSchema.parse(options.initialClaimedDraft);
      this.initialClaimedDraft = draft;
      this.draftRepository.adoptClaimed(draft);
      this.acceptPersistedEnvelope(draft);
    }
    this.draftPersister = createSessionDraftPersister<
      VideoSessionDraftEnvelope,
      PersistedSessionDraftEnvelope
    >({
      repository: {
        save: async (draft, options) => {
          const signature = confirmedExportKey(draft);
          const saved = await this.draftRepository.save(draft, options);
          this.confirmedExport =
            signature && saved.status === 'active'
              ? { signature, revision: saved.revision }
              : undefined;
          return saved;
        }
      },
      buildEnvelope: () => this.buildDraftEnvelope(),
      removeEmpty: () => this.remove(),
      onPersistedEnvelope: (envelope) => this.acceptPersistedEnvelope(envelope)
    });
  }
  get isTerminalPending(): boolean {
    return this.terminalState.targets !== null;
  }
  suspend(): void {
    this.leaseLifecycle.clear();
    this.stopDraftPersistence?.();
    this.screenshotHydrationGeneration += 1;
    void this.draftPersister.dispose().catch(() => undefined);
  }
  isTrackingPageUrl(url: string): boolean {
    return this.activeDraftPageUrl === url;
  }
  updateActivePageUrl(url: string): void {
    this.activeDraftPageUrl = url;
  }
  syncCommentDrafts(): Record<string, string> {
    return syncVideoSessionCommentDraftsFromDom(this.options.state, this.options.dom);
  }
  bindPersistence(): void {
    this.stopDraftPersistence?.();
    this.screenshotCacheMaintenance.pruneExpiredOnce();
    const view = this.options.doc.defaultView;
    if (!view) {
      return;
    }
    const flushActive = () => void this.flushNow('active');
    const flushRestorable = () => void this.flushNow('restorable');
    const pruneToLimits = () => this.screenshotCacheMaintenance.pruneToLimitsBestEffort();
    const stop = bindVideoSessionDraftPersistence(view, flushRestorable, flushActive);
    view.addEventListener('pagehide', pruneToLimits, { passive: true });
    this.stopDraftPersistence = () => {
      stop();
      view.removeEventListener('pagehide', pruneToLimits);
      this.stopDraftPersistence = null;
    };
  }
  async dispose(options: { flush?: boolean } = {}): Promise<void> {
    this.stopDraftPersistence?.();
    this.screenshotHydrationGeneration += 1;
    this.screenshotCacheMaintenance.pruneToLimitsBestEffort();
    await this.draftPersister.dispose(options);
    await this.leaseLifecycle.release();
  }
  async restoreDraftState(): Promise<boolean> {
    const restoreTimer = createFeatureTimer();
    const initialClaimedDraft = this.initialClaimedDraft;
    assertSessionDraftRestorePage(initialClaimedDraft, this.options.doc.location.href);
    this.initialClaimedDraft = undefined;
    const selected: SessionDraftSelectAndClaimResult = initialClaimedDraft
      ? {
          outcome: 'claimed',
          revision: initialClaimedDraft.revision,
          envelope: initialClaimedDraft,
          selectionReason: 'restorable',
          invalidRemovedCount: 0
        }
      : await this.draftRepository.selectAndClaim({
          operation: 'selectAndClaim',
          requestId:
            typeof globalThis.crypto?.randomUUID === 'function'
              ? globalThis.crypto.randomUUID()
              : `video-claim-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          mode: 'video',
          pageUrl: this.options.doc.location.href
        });
    if (selected.outcome === 'conflict' && selected.code === 'OWNER_ACTIVE') return false;
    if (selected.outcome === 'conflict' || selected.outcome === 'recovery_failed') {
      throw new Error(selected.code);
    }
    const candidates =
      selected.outcome === 'claimed' && selected.envelope?.mode === 'video'
        ? [selected.envelope]
        : [];
    const draft = pickVideoSessionDraftCandidate(candidates);
    if (!draft) {
      this.draftId = createVideoSessionDraftId();
      this.screenshotHydrationGeneration += 1;
      return false;
    }
    let telemetryCaptures = readVideoDraftRestoreTelemetryCaptures(draft);
    try {
      const payload = await unpackLargeComments(draft.payload as VideoSessionDraftPayloadShape);
      const hydrated = hydrateVideoSessionDraft(payload, this.options.doc.location.href);
      telemetryCaptures = hydrated.captures;
      applyRestoredVideoDraft(this.options, payload, hydrated);
      this.options.destinationState.applyMetadata(hydrated.destination);
      // An editor mounted from a claim owns that exact revision. A new
      // runtime is not a new draft, even on the first edit after restore.
      this.draftId = draft.draftId;
      if (!hasPersistedSessionDraftRevision(draft)) {
        throw new Error('SESSION_DRAFT_REVISION_INVALID');
      }
      this.acceptPersistedEnvelope(draft);
      this.legacyMigration = null;
      this.legacyMigrationRequestId = null;
      const generation = ++this.screenshotHydrationGeneration;
      const captures = this.options.state.captures;
      scheduleVideoDraftScreenshotHydration({
        preserveRefs: true,
        captures,
        restoreTimer,
        options: this.options,
        isCurrent: () =>
          generation === this.screenshotHydrationGeneration &&
          this.options.state.captures === captures,
        scheduleSave: () => this.scheduleSave()
      });
      return true;
    } catch (error) {
      trackVideoDraftRestoreEvent(
        this.options.trackDraftRestoreEvent,
        buildVideoDraftRestoreTelemetryParams({
          captures: telemetryCaptures,
          outcome: 'failed',
          restoreTimer
        })
      );
      throw error;
    }
  }
  handleLegacyRestore(capture: LoadedStoredVideoCaptureData): void {
    this.legacyMigration = capture.migration;
    this.legacyMigrationRequestId = createLegacyVideoMigrationRequestId();
  }
  async scheduleSave(): Promise<void> {
    if (this.terminalState.targets !== null) throw new Error('SESSION_DRAFT_TERMINAL_PENDING');
    const envelope = this.buildDraftEnvelope();
    if (!envelope) return this.flushEmptyDraft();
    if (this.legacyMigration) {
      await this.persistLegacyMigration(envelope);
    } else {
      await this.draftPersister.scheduleSave();
    }
  }

  async flushNow(
    status: SessionDraftStatus = 'active',
    discard = false
  ): Promise<VideoHintState | null> {
    if (this.terminalState.targets !== null) return 'failure';
    this.pendingDraftStatus = status;
    const cleanupState = this.options.readCleanupState();
    try {
      const previous = this.options.state.commentDrafts;
      let unscheduledInput = false;
      const result = await flushVideoSessionDraftNow({
        state: this.options.state,
        isCleaningUp: cleanupState.isCleaningUp,
        syncCommentDrafts: () => {
          const latest = this.syncCommentDrafts();
          // Commit a field that has not yet fired its debounced save before
          // releasing. Existing pending writes use the same persister.
          unscheduledInput =
            Object.keys(previous).length !== Object.keys(latest).length ||
            Object.keys(latest).some((id) => previous[id] !== latest[id]);
        },
        buildDraftEnvelope: () => this.buildDraftEnvelope(),
        removeDraft: () => this.flushEmptyDraft(),
        persistDraft: () => {
          if (
            status === 'restorable' &&
            !this.legacyMigration &&
            !this.options.state.exportAttempt
          ) {
            const transfer = this.draftPersister.handoffPending?.((id) => {
              const envelope = this.buildDraftEnvelope();
              if (!envelope) return;
              return this.draftRepository
                .releaseAfterSave(id, envelope)
                ?.then((saved) => this.acceptPersistedEnvelope(saved));
            }, unscheduledInput);
            if (transfer) return transfer.catch(() => this.persistDraftNow());
          }
          return status === 'restorable' && !unscheduledInput
            ? settleSessionDraftPersister(this.draftPersister, async () => {
                if (!this.leaseLifecycle.current) await this.persistDraftNow();
                await this.leaseLifecycle.release();
              })
            : this.persistDraftNow();
        },
        trackSavingState: status === 'active' && cleanupState.shouldTrackSavingState
      });
      return result;
    } catch (error) {
      if (discard && error instanceof DraftPayloadRejected) throw error;
      return 'failure';
    } finally {
      this.pendingDraftStatus = 'active';
    }
  }

  private flushEmptyDraft(): Promise<void> {
    return this.legacyMigration
      ? this.remove()
      : flushVideoSessionDraftPersister(this.draftPersister);
  }

  async remove(): Promise<void> {
    await this.removeOnce(createVideoSessionDraftStorageKey(this.activeDraftPageUrl, this.draftId));
    this.leaseLifecycle.clear();
    this.legacyMigration = null;
    this.legacyMigrationRequestId = null;
    this.screenshotHydrationGeneration += 1;
  }

  async finalizeTerminal(status: SessionDraftTerminalStatus, source?: 'button'): Promise<boolean> {
    this.syncCommentDrafts();
    const hasTerminalTarget =
      Boolean(this.options.state.notebook || this.options.state.notebookMeta?.pasteFailed) ||
      this.options.state.captures.length > 0 ||
      Object.keys(this.options.state.commentDrafts).length > 0 ||
      this.options.destinationState.metadata !== undefined ||
      this.leaseLifecycle.current?.draftId === this.draftId ||
      this.legacyMigration !== null;
    if (!hasTerminalTarget) {
      return true;
    }
    this.leaseLifecycle.stop(true);
    const finalized = await finalizeVideoSessionTerminalDraft({
      status,
      repository: this.draftRepository,
      state: this.terminalState,
      flushPendingDraft: async () => {
        // The acknowledged saved marker already contains this exact body.
        // Keep the terminal read, revision check, finalization and removal.
        if (
          status === 'exported' &&
          !this.legacyMigration &&
          !this.draftPersister.hasPending() &&
          this.confirmedExport &&
          this.leaseLifecycle.current?.revision === this.confirmedExport.revision &&
          this.confirmedExport.signature === confirmedExportKey(this.buildDraftEnvelope())
        )
          return;
        const result = await this.flushNow(
          'active',
          source === 'button' && status === 'discarded' && !this.legacyMigration
        );
        if (result === 'failure') {
          throw new Error('SESSION_DRAFT_TERMINAL_FLUSH_FAILED');
        }
      },
      ownsCurrent: () => this.leaseLifecycle.current?.draftId === this.draftId,
      buildEnvelope: (options) => this.buildDraftEnvelope(options),
      cleanupTerminalDrafts: () =>
        cleanupVideoDraftTerminalArtifacts({
          removeDraft: () => this.remove(),
          captures: this.options.state.captures,
          screenshotCache: this.options.screenshotCache
        })
    });
    if (finalized.outcome === 'completed') {
      this.leaseLifecycle.clear();
    } else if (
      finalized.latestCommittedEnvelope?.lease &&
      finalized.latestCommittedEnvelope.mode === 'video'
    ) {
      this.acceptPersistedEnvelope(finalized.latestCommittedEnvelope);
    } else if (this.leaseLifecycle.current?.lease) {
      this.acceptPersistedEnvelope(this.leaseLifecycle.current);
    }
    return finalized.outcome === 'completed';
  }

  private buildDraftEnvelope(
    options: import('./videoSessionDraftTerminal').BuildVideoSessionDraftEnvelopeOptions = {}
  ): VideoSessionDraftEnvelope | null {
    return buildVideoDraftEnvelopeFromRuntime(
      this.options,
      {
        draftId: this.draftId,
        activePageUrl: this.activeDraftPageUrl,
        pendingStatus: this.pendingDraftStatus
      },
      options
    );
  }
  private readonly removals = new Map<string, Promise<void>>();
  private removeOnce(key: string): Promise<void> {
    const pending = this.removals.get(key);
    if (pending) return pending;
    const removal = this.draftRepository.remove({ key }).finally(() => this.removals.delete(key));
    this.removals.set(key, removal);
    return removal;
  }

  private async persistDraftNow(): Promise<void> {
    if (this.legacyMigration) {
      const envelope = this.buildDraftEnvelope();
      if (envelope) await this.persistLegacyMigration(envelope);
      return;
    }
    await flushVideoSessionDraftPersister(this.draftPersister);
  }

  private async persistLegacyMigration(envelope: VideoSessionDraftEnvelope): Promise<void> {
    const migration = this.legacyMigration;
    if (!migration) return;
    const result = await persistLegacyVideoCaptureMigration({
      repository: this.draftRepository,
      migration,
      requestId: (this.legacyMigrationRequestId ??= createLegacyVideoMigrationRequestId()),
      envelope
    });
    this.acceptPersistedEnvelope(result.envelope);
    if (!result.cleanupPending) {
      this.legacyMigration = null;
      this.legacyMigrationRequestId = null;
    } else {
      this.logSupersededDurableCleanupError(new Error('MIGRATION_CLEANUP_PENDING'));
    }
  }

  private logSupersededDurableCleanupError(error: unknown): void {
    console.warn('[VideoSession] Failed to clear superseded durable draft sources:', error);
  }

  private acceptPersistedEnvelope(
    envelope: Parameters<typeof this.leaseLifecycle.accept>[0]
  ): void {
    this.leaseLifecycle.accept(envelope);
  }
}
