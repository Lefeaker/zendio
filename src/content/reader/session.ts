import type { SessionExportRecoveryAction } from '@shared/sessionDrafts/exportAttempt';
import { isDraftTooLarge } from '../sessionDrafts/sessionDraftPersister';
import { createReaderNotebook, restoredReaderNotebook } from './readerNotebookModel';
import { notebookFields } from '@content/shared/panels/notebookDocument';
import { assertSessionDraftRestorePage } from '../sessionDrafts/sessionDraftClientState';
import { createSessionEndingCoordinator } from '../sessionMutations/sessionEndingCoordinator';
import {
  setSessionPanelRecovery,
  showSessionExportNotice
} from '../shared/panels/sessionPanelRecovery';
import type { ClipPromptGateway } from '../clipper/application/clipPromptGateway';
import { generateClipperTitle } from '../clipper/utils/datetime';
import { DEFAULT_FRAGMENT_CONFIG } from '../clipper/services/fragmentConfig';
import { handleReaderKeydown, isNodeInsideReaderUi } from './sessionDom';
import { ReaderSessionState, resolveReadingConfig } from './sessionState';
import type { ExternalHighlightPayload, ReaderBootstrapHighlight } from './types';
import type { ReaderSelectionPayload } from './services/selectionController';
import type { ReaderHighlightManager } from './services/highlightManager';
import type { ReaderPanelCoordinator } from './panelCoordinator';
import type { ReaderSelectionController } from './services/selectionController';
import type { ReaderEnvironmentController } from './environmentController';
import type { ReaderSessionLifecycle } from './sessionLifecycle';
import type { ReadingSessionOptions } from '../../shared/types/options';
import { bucketCount, createFeatureTimer } from '../../shared/analytics/featureTimer';
import {
  clearReaderSession,
  isReaderSessionActive,
  registerReaderSession
} from '../runtime/contentSessionRegistry';
import { clearHighlightThemeState } from '../shared/highlightThemeState';
import { ContentExportDestinationState } from '../shared/exportDestinationState';
import type { ClipPayload } from '../../shared/types';
import type { ReaderSessionDependencies as FullReaderSessionDependencies } from './sessionTypes';
import { createSessionMutationRunner, type SessionMutationTransaction } from '../sessionDrafts';
import type { SessionDraftTerminalStatus } from '@shared/sessionDrafts';
import {
  applyReaderHighlightFromRange,
  cancelReaderSession,
  finishReaderSession,
  showReaderExportRecovery,
  focusReaderHighlight,
  handleReaderSessionMouseUp,
  handleReaderSessionSelection,
  ingestExternalReaderHighlight,
  removeReaderHighlight,
  submitReaderExportComment,
  submitReaderHighlightEdit,
  trackReaderUsageEvent
} from './sessionOperations';
import { sameReaderLocation } from './sessionOperationSelection';
import { restoreReaderSessionDraftHighlights } from './sessionDrafts';
import { ReaderSessionDraftController } from './readerSessionDraftController';
import { getSessionDraftRuntimeMessenger } from '../sessionDrafts/sessionDraftTabContext';
const ADD_HIGHLIGHT_EVENT = 'aiob-reader:add-highlight';
export type { ReaderSessionDependencies } from './sessionTypes';
export class ReaderSession {
  private readonly state = new ReaderSessionState();
  private readonly highlightManager: ReaderHighlightManager;
  private readonly panelCoordinator: ReaderPanelCoordinator;
  private readonly selectionController: ReaderSelectionController;
  private readonly environment: ReaderEnvironmentController;
  private readonly lifecycle: ReaderSessionLifecycle;
  private readonly destinationState: ContentExportDestinationState;
  private readonly draftController: ReaderSessionDraftController | null;
  private readonly draftMutationRunner = createSessionMutationRunner();
  private pendingDraftMutations = 0;
  private get draftId(): string | null {
    return this.draftController?.identity.draftId ?? null;
  }
  private get draftCreatedAt(): number | null {
    return this.draftController?.identity.draftCreatedAt ?? null;
  }
  private get draftStorageKey(): string | null {
    return this.draftController?.identity.draftStorageKey ?? null;
  }
  private readonly initialLocation: string;
  private readonly initialTitle: string;
  private get operationContext() {
    return {
      session: this,
      doc: this.doc,
      url: this.url,
      isOriginalDocument: () => sameReaderLocation(this.initialLocation, this.doc),
      clipPrompt: this.clipPrompt,
      state: this.state,
      highlightManager: this.highlightManager,
      panelCoordinator: this.panelCoordinator,
      lifecycle: this.lifecycle,
      dependencies: this.dependencies,
      getExportDestinationMetadata: () => this.destinationState.metadata,
      getExportTargetPreview: () => this.destinationState.currentPreview,
      refreshDestinationPreview: () => this.refreshDestinationPreview(),
      persistDraftMutation: () => this.persistDraftMutation(),
      persistExportAttempt: async () => {
        if (!this.draftController) throw new Error('SESSION_DRAFT_UNAVAILABLE');
        await this.draftController.persistMutationNow();
      },
      resumeExport: (action: SessionExportRecoveryAction) => void this.finish(action),
      disposeDraftPersistence: () => this.disposeDraftPersistence(),
      clearPersistedDraft: () => this.clearPersistedDraft(),
      finalizeTerminalDraft: async (status: SessionDraftTerminalStatus, source?: 'button') =>
        (await this.draftController?.finalizeTerminalDraft(status, source)) ?? true,
      runDraftMutation: <Result>(transaction: SessionMutationTransaction<Result, void>) =>
        this.runDraftMutation(transaction)
    };
  }
  constructor(
    private readonly doc: Document,
    private readonly url: string,
    private readonly clipPrompt: ClipPromptGateway,
    private readonly dependencies: FullReaderSessionDependencies
  ) {
    this.initialLocation = this.doc.location?.href;
    this.initialTitle = this.doc.title;
    this.highlightManager = this.dependencies.createHighlightManager(this.doc);
    this.panelCoordinator = this.dependencies.createPanelCoordinator({
      viewFactory: this.dependencies.viewFactory,
      callbacks: {
        notebook: createReaderNotebook(
          () => this.operationContext,
          () => this.draftMutationRunner.waitForIdle()
        ),
        onFinish: () => this.finish(),
        onCancel: (source) => this.cancel(source),
        onSelectDestination: (id) => this.selectDestination(id),
        onDeleteHighlight: (id) => this.removeHighlightById(id),
        onSubmitHighlightEdit: (id, comment) => this.submitHighlightEdit(id, comment),
        onFocusHighlight: (id) => focusReaderHighlight(this.operationContext, id)
      },
      reconstructText: (highlight) => this.highlightManager.reconstructText(highlight),
      onCommentDraftChange: () => this.draftController?.autosaveCommentDraftMutation()
    });
    this.selectionController = this.dependencies.createSelectionController({
      doc: this.doc,
      fragmentConfig: DEFAULT_FRAGMENT_CONFIG,
      canHandleSelection: () =>
        !this.state.ending &&
        !this.state.disconnected &&
        !this.state.handlingSelection &&
        !this.state.exporting &&
        !this.state.exportDispatched &&
        !this.state.saving,
      isNodeInsideUi: (node) =>
        isNodeInsideReaderUi(node, this.panelCoordinator.getElement(), this.doc),
      onSelectionReady: (payload) => {
        void this.handleSelection(payload);
      }
    });
    this.environment = this.dependencies.createEnvironmentController(
      {
        doc: this.doc,
        optionsRepository: this.dependencies.optionsRepository
      },
      {
        onMessagesUpdate: (messages) => {
          this.state.messages = messages;
          this.panelCoordinator.updateMessages(messages, this.state.highlights);
        },
        onFragmentConfigUpdate: (config) => {
          this.selectionController.updateFragmentConfig(config);
        }
      }
    );
    this.lifecycle = this.dependencies.createLifecycle(
      {
        doc: this.doc,
        selectionController: this.selectionController,
        panelCoordinator: this.panelCoordinator,
        environment: this.environment,
        externalHighlightEvent: ADD_HIGHLIGHT_EVENT
      },
      {
        onSelection: (_payload) => {
          // Selection flow is already owned by the selection controller wiring.
        },
        onExternalHighlight: (payload) => this.ingestExternalHighlightPayload(payload),
        onKeydown: (event) => {
          handleReaderKeydown(event, {
            isPanelEditing: () => this.panelCoordinator.isEditing(),
            onCancel: () => this.cancel(),
            onFinish: () => this.finish()
          });
        }
      }
    );
    this.destinationState = new ContentExportDestinationState(
      this.dependencies.optionsRepository,
      () => this.createDestinationPayload(),
      this.dependencies.optionsPageUrl
    );
    const sessionDraftRetentionPolicy =
      this.dependencies.sessionDraftStoragePolicy?.retentionPolicy;
    const sessionDraftSender =
      this.dependencies.sessionDraftSender ?? getSessionDraftRuntimeMessenger();
    this.draftController = sessionDraftSender
      ? new ReaderSessionDraftController({
          doc: this.doc,
          pageUrl: this.url,
          sendMessage: sessionDraftSender,
          getPageTitle: () => this.getDraftPageTitle(),
          getNotebook: () => notebookFields(this.state),
          getHighlights: () => this.state.highlights,
          getExportAttempt: () => this.state.exportAttempt,
          getCommentDrafts: () => this.panelCoordinator.snapshotCommentDrafts(),
          getDestinationMetadata: () => this.destinationState.metadata,
          onPersistenceFailure: (error) =>
            this.panelCoordinator.applyHint(
              isDraftTooLarge(error) ? 'draftTooLarge' : 'draftFailure',
              this.state.highlights.length
            ),
          ...(this.dependencies.sessionDraftLeaseOwners
            ? { leaseOwnerRegistry: this.dependencies.sessionDraftLeaseOwners }
            : {}),
          ...(this.dependencies.initialClaimedDraft
            ? { initialClaimedDraft: this.dependencies.initialClaimedDraft }
            : {}),
          ...(sessionDraftRetentionPolicy ? { retentionPolicy: sessionDraftRetentionPolicy } : {})
        })
      : null;
  }
  async initialize(
    initialHighlights?: ReaderBootstrapHighlight | ReaderBootstrapHighlight[]
  ): Promise<void> {
    await this.start(initialHighlights);
  }

  destroy(): void {
    this.cancel();
  }

  __setTestHighlights(
    records: Array<{
      id: string;
      selectedHtml: string;
      selectedText: string;
      comment: string;
      fragmentUrl: string;
      wrapper: HTMLElement;
    }>
  ): void {
    this.state.highlights = records.map((record) => ({
      id: record.id,
      selectedHtml: record.selectedHtml,
      selectedText: record.selectedText,
      comment: record.comment,
      fragmentUrl: record.fragmentUrl,
      wrapper: record.wrapper,
      wrapperSegments: [record.wrapper],
      createdAt: Date.now()
    }));
    this.syncHighlightsUi();
  }

  get __testHighlights(): Array<{
    id: string;
    selectedHtml: string;
    selectedText: string;
    comment: string;
    fragmentUrl: string;
    wrapper: HTMLElement;
  }> {
    return this.state.highlights;
  }

  async start(
    initialHighlights?: ReaderBootstrapHighlight | ReaderBootstrapHighlight[]
  ): Promise<void> {
    if (isReaderSessionActive(this.doc)) {
      return;
    }

    registerReaderSession(this, this.doc);
    const assertRestorePage = () =>
      assertSessionDraftRestorePage(this.dependencies.initialClaimedDraft, this.doc.location.href);

    try {
      // Starting, editing and ending share one queue so a late draft cannot outlive cancel.
      await this.runDraftMutation({
        apply: () => undefined,
        save: async () => {
          const [, readingConfig] = await Promise.all([
            this.lifecycle.start(assertRestorePage),
            this.loadReadingConfig()
          ]);
          if (this.state.disconnected) return;
          assertRestorePage();
          this.applyReadingConfig(readingConfig);
          this.state.analyticsTimer = createFeatureTimer();
          this.state.analyticsSource = 'unknown';
          this.applyInitialDestination(initialHighlights);
          const bootstrappedHighlights = this.bootstrapHighlights(initialHighlights);
          setSessionPanelRecovery(this.doc, 'reader', this.state.ending ? 'busy' : 'loading');
          const loadedDraft = await this.hydrateStoredDraft();
          if (this.state.ending || this.state.disconnected) return;
          assertRestorePage();
          await this.destinationState.startWatching((preview) =>
            this.panelCoordinator.updateDestination(preview)
          );
          if (this.state.ending || this.state.disconnected) return;
          assertRestorePage();
          this.draftController?.bindLifecycleListeners();
          this.watchReadingConfig();
          void trackReaderUsageEvent(this.operationContext, 'reader_session_started', {
            source: this.state.analyticsSource
          });
          this.panelCoordinator.refreshHint(this.state.highlights.length);
          if (loadedDraft || bootstrappedHighlights > 0) this.queueDraftPersistence();
        },
        rollback: () => this.cleanup(),
        onSaveError: (error) => {
          throw error;
        }
      });
    } catch (error) {
      this.state.analyticsTimer = null;
      await this.disposeDraftPersistence();
      clearReaderSession(this, this.doc);
      throw error;
    } finally {
      if (!this.state.ending && !this.state.disconnected)
        setSessionPanelRecovery(this.doc, 'reader', 'ready');
      if (this.state.exportAttempt) showReaderExportRecovery(this.operationContext);
    }
  }

  private bootstrapHighlights(
    initialHighlights?: ReaderBootstrapHighlight | ReaderBootstrapHighlight[]
  ): number {
    const bootHighlights = initialHighlights
      ? Array.isArray(initialHighlights)
        ? initialHighlights
        : [initialHighlights]
      : [];

    for (const highlight of bootHighlights) {
      try {
        applyReaderHighlightFromRange(
          this.operationContext,
          highlight.range,
          highlight.selectedHtml,
          highlight.selectedText,
          highlight.comment
        );
      } catch (error) {
        console.error('[ReaderSession] Failed to add initial highlight:', error);
      }
    }
    return bootHighlights.length;
  }

  private applyInitialDestination(
    initialHighlights?: ReaderBootstrapHighlight | ReaderBootstrapHighlight[]
  ): void {
    const bootHighlights = initialHighlights
      ? Array.isArray(initialHighlights)
        ? initialHighlights
        : [initialHighlights]
      : [];
    const initialDestination = bootHighlights.find(
      (highlight) => highlight.destination
    )?.destination;
    this.destinationState.applyMetadata(initialDestination);
  }

  private async hydrateStoredDraft(): Promise<boolean> {
    if (!this.draftController) return false;
    const restoreDurationBucket = this.state.analyticsTimer?.durationBucket() ?? 'under_100ms';
    try {
      const loadedDraftResult = await this.draftController.loadLatestResult();
      if (loadedDraftResult.status === 'none') {
        return false;
      }
      if (loadedDraftResult.status === 'invalid_removed') {
        void trackReaderUsageEvent(this.operationContext, 'reader_draft_restored', {
          highlight_count_bucket: bucketCount(loadedDraftResult.highlightCount),
          outcome: 'failed',
          duration_bucket: restoreDurationBucket
        });
        return false;
      }

      const loadedDraft = loadedDraftResult.draft;
      const note = await restoredReaderNotebook(loadedDraft.payload);
      this.draftController.claimLoadedDraft(loadedDraft);
      if (this.state.disconnected) this.draftController.suspend();
      if (this.state.ending || this.state.disconnected) return true;
      assertSessionDraftRestorePage(this.dependencies.initialClaimedDraft, this.doc.location.href);
      try {
        const restored = restoreReaderSessionDraftHighlights({
          doc: this.doc,
          highlightManager: this.highlightManager,
          highlights: loadedDraft.payload.highlights
        });

        Object.assign(this.state, note);
        this.state.exportAttempt = loadedDraft.payload.exportAttempt;
        this.destinationState.applyMetadata(loadedDraft.payload.destination);
        this.panelCoordinator.hydrateCommentDrafts(loadedDraft.payload.commentDrafts);
        this.state.highlights = [...restored.highlights, ...this.state.highlights];
        this.syncHighlightsUi();
        if (restored.detachedHighlightIds.length && !this.state.exportAttempt)
          showSessionExportNotice(this.doc, 'reader', 'readerUnlocatedHighlights');
        void trackReaderUsageEvent(this.operationContext, 'reader_draft_restored', {
          highlight_count_bucket: bucketCount(loadedDraftResult.highlightCount),
          outcome: 'completed',
          detached_highlight_count_bucket: bucketCount(restored.detachedHighlightIds.length),
          duration_bucket: restoreDurationBucket
        });
        return true;
      } catch (error) {
        await this.draftController.discardStoredDraftCandidate(loadedDraft.storageKey);
        console.warn('[ReaderSession] Failed to hydrate stored session draft:', error);
        void trackReaderUsageEvent(this.operationContext, 'reader_draft_restored', {
          highlight_count_bucket: bucketCount(loadedDraftResult.highlightCount),
          outcome: 'failed',
          duration_bucket: restoreDurationBucket
        });
        return false;
      }
    } catch (error) {
      console.warn('[ReaderSession] Failed to hydrate stored session draft:', error);
      return false;
    }
  }

  private async loadReadingConfig(): Promise<ReadingSessionOptions> {
    try {
      return resolveReadingConfig(await this.dependencies.readerRepository.getReadingConfig());
    } catch (error) {
      console.warn('[ReaderSession] Failed to load reading config, using defaults:', error);
      return resolveReadingConfig();
    }
  }

  private watchReadingConfig(): void {
    this.state.stopReadingConfigWatcher?.();
    this.state.stopReadingConfigWatcher = this.dependencies.readerRepository.onConfigChange(
      (config) => {
        this.applyReadingConfig(resolveReadingConfig(config));
      }
    );
  }

  private applyReadingConfig(config: ReturnType<typeof resolveReadingConfig>): void {
    this.state.readingConfig = config;
    this.highlightManager.applyTheme(config.highlightTheme);
  }

  private async handleSelection(payload: ReaderSelectionPayload): Promise<void> {
    await handleReaderSessionSelection(this.operationContext, payload);
  }

  private async handleMouseUp(event: MouseEvent): Promise<void> {
    await handleReaderSessionMouseUp(this.operationContext, event);
  }

  ingestExternalHighlight(
    range: Range,
    selectedHtml: string,
    selectedText: string,
    comment: string
  ): void {
    this.ingestExternalHighlightPayload({ range, selectedHtml, selectedText, comment });
  }

  private ingestExternalHighlightPayload(payload: ExternalHighlightPayload): void {
    if (this.state.ending || this.state.disconnected) return;
    void ingestExternalReaderHighlight(this.operationContext, payload);
  }

  private syncHighlightsUi(): void {
    this.highlightManager.sortByDocumentOrder(this.state.highlights);
    this.panelCoordinator.updateHighlights(this.state.highlights);
  }

  suspendForReload(): void {
    this.state.disconnected = true;
    this.state.ending = true;
    this.draftController?.suspend();
    this.selectionController.stop();
    this.destinationState.dispose();
    this.environment.stop();
  }

  private readonly runEnding = createSessionEndingCoordinator({
    state: this.state,
    waitForIdle: () => this.draftMutationRunner.waitForIdle(),
    comments: () => this.panelCoordinator.snapshotCommentDrafts(),
    submit: (id, comment) => submitReaderExportComment(this.operationContext, id, comment),
    hasPendingFinalization: () =>
      isReaderSessionActive(this.doc) &&
      (this.state.exportDispatched || this.draftController?.isTerminalPending === true),
    present: (mode) => setSessionPanelRecovery(this.doc, 'reader', mode),
    onError: (error) => {
      console.warn('[ReaderSession] Failed to close session:', error);
      this.panelCoordinator.applyHint('failure', this.state.highlights.length);
    }
  });

  private finish(recovery?: SessionExportRecoveryAction): Promise<void> {
    const finish = () =>
      finishReaderSession(
        this.operationContext,
        () => this.loadReadingConfig(),
        (config) => this.applyReadingConfig(config)
      );
    return this.runEnding(finish, { recovery });
  }

  private async refreshDestinationPreview(): Promise<void> {
    this.panelCoordinator.updateDestination(await this.destinationState.refresh());
  }
  private async selectDestination(id: string): Promise<void> {
    if (this.state.ending || this.state.disconnected) return;
    const previousMetadata = this.destinationState.metadata;
    const previousPreview = this.destinationState.currentPreview;

    await this.runDraftMutation({
      apply: () => {
        this.destinationState.select(id);
        return { previousMetadata, previousPreview };
      },
      save: async () => {
        await this.refreshDestinationPreview();
        await this.persistDraftMutation();
      },
      rollback: async ({ previousMetadata, previousPreview }) => {
        this.destinationState.applyMetadata(previousMetadata);
        if (previousMetadata) {
          await this.refreshDestinationPreview();
        } else {
          this.panelCoordinator.updateDestination(previousPreview);
        }
        this.panelCoordinator.applyHint('failure', this.state.highlights.length);
      },
      onSaveError: (error) => {
        console.warn('[ReaderSession] Failed to save export destination:', error);
      }
    });
  }

  private createDestinationPayload(): ClipPayload {
    const parsedUrl = URL.canParse(this.url) ? new URL(this.url) : null;
    const title = this.getDraftPageTitle();
    const identity = this.state.exportIdentity;
    const domain = parsedUrl?.hostname ?? '';
    const markdown = this.state.highlights
      .map((highlight) => this.highlightManager.reconstructText(highlight))
      .join('\n\n');
    return {
      markdown: markdown || title,
      title: generateClipperTitle(title, new Date(identity.exportStartedAt), identity.operationId),
      type: 'clipper',
      meta: {
        url: this.url,
        sourceUrl: this.url,
        resolvedUrl: this.url,
        ...(domain ? { domain } : {}),
        ...identity,
        readerMode: true
      }
    };
  }

  private cancel(source?: 'button'): void {
    void this.runEnding(() => cancelReaderSession(this.operationContext, source));
  }

  private getDraftPageTitle(): string {
    return (
      (this.initialLocation === this.doc.location?.href ? this.doc.title : this.initialTitle) ||
      (URL.canParse(this.url) ? new URL(this.url).hostname : null) ||
      'Untitled'
    );
  }

  private async persistDraftMutation(): Promise<void> {
    await this.draftController?.persistMutation();
  }

  private queueDraftPersistence(): void {
    this.draftController?.queuePersistence();
  }

  private async runDraftMutation<Result>(
    transaction: SessionMutationTransaction<Result, void>
  ): Promise<boolean> {
    this.pendingDraftMutations += 1;
    this.state.saving = true;

    try {
      return await this.draftMutationRunner.run({
        ...transaction,
        shouldRun: () => !this.state.disconnected
      });
    } finally {
      this.pendingDraftMutations = Math.max(0, this.pendingDraftMutations - 1);
      this.state.saving = this.pendingDraftMutations > 0;
    }
  }

  private async clearPersistedDraft(): Promise<void> {
    await this.draftController?.clearPersistedDraft();
  }

  private async flushDraftForRestore(): Promise<void> {
    await this.draftController?.flushForRestore();
  }

  private async disposeDraftPersistence(): Promise<void> {
    this.destinationState.dispose();
    await this.draftController?.dispose();
  }
  private cleanup(): void {
    this.destinationState.dispose();
    this.lifecycle.cleanup();
    this.state.stopReadingConfigWatcher?.();
    this.state.stopReadingConfigWatcher = null;

    for (const highlight of this.state.highlights) {
      this.highlightManager.unwrapHighlight(highlight);
    }
    this.state.highlights = [];

    clearReaderSession(this, this.doc);
    this.state.exporting = false;
    this.state.handlingSelection = false;
    clearHighlightThemeState(this.doc);

    if (this.state.highlightFocusTimeout !== null) {
      this.doc.defaultView?.clearTimeout(this.state.highlightFocusTimeout);
      this.state.highlightFocusTimeout = null;
    }

    this.doc.defaultView?.getSelection()?.removeAllRanges();
  }

  private async removeHighlightById(id: string): Promise<void> {
    if (this.state.ending || this.state.disconnected) return;
    const saved = await removeReaderHighlight(this.operationContext, id);
    if (!saved) {
      throw new Error('Failed to save reader highlight removal.');
    }
  }

  private async submitHighlightEdit(id: string, nextComment: string): Promise<void> {
    if (this.state.ending || this.state.disconnected) return;
    const saved = await submitReaderHighlightEdit(this.operationContext, id, nextComment);
    if (!saved) {
      throw new Error('Failed to save reader highlight edit.');
    }
  }
}
