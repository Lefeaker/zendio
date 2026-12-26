import { findVideoControlObserverRoot } from './videoPromptObserver';
import type { SessionExportRecoveryAction } from '@shared/sessionDrafts/exportAttempt';
import { isDraftTooLarge } from '../sessionDrafts/sessionDraftPersister';
import { createVideoNotebook } from './videoNotebookModel';
import { assertSessionDraftRestorePage } from '../sessionDrafts/sessionDraftClientState';
import { createSessionEndingCoordinator } from '../sessionMutations/sessionEndingCoordinator';
import { showMissingScreenshot, clearMissingScreenshotNotice } from './videoSessionExportRecovery';
import {
  setSessionPanelRecovery,
  showSessionExportNotice
} from '../shared/panels/sessionPanelRecovery';
import { bucketCount } from '../../shared/analytics';
import type { ReaderHighlightTheme } from '../../shared/types/options';
import type { VideoAddCaptureSource } from './application/videoPanelModel';
import type { VideoFragmentCapture, VideoTimestampCapture } from './types';
import { FragmentHighlighter, DEFAULT_HIGHLIGHT_THEME } from './fragmentHighlighter';
import { DEFAULT_SESSION_MESSAGES, type VideoSessionMessages } from './sessionMessages';
import { VideoHintManager, type VideoHintState } from './videoHintManager';
import type { VideoSessionAddCaptureOptions, VideoSessionDependencies } from './sessionTypes';
import type { VideoSessionStartOptions } from './application/videoSessionPort';
import { VideoSessionState } from './sessionState';
import {
  getVideoDocumentSelection,
  isVideoRangeInsideUi,
  resolveVideoHintState
} from './videoSessionSelection';
import { isVideoSessionActive, registerVideoSession } from '../runtime/contentSessionRegistry';
import {
  applyVideoSessionHighlightTheme,
  beginVideoSessionAnalytics,
  cancelVideoSession,
  cleanupVideoSession,
  finishVideoSession,
  focusVideoSessionCapture,
  showVideoExportRecovery,
  syncHydratedVideoPanel,
  handleVideoSessionAddCapture,
  resolveCaptureVideo,
  ingestVideoSessionTextCapture
} from './sessionOperations';
import {
  removeVideoSessionCapture,
  commitVideoSessionCaptureEdit,
  submitVideoSessionCaptureEdit,
  toggleVideoSessionCaptureScreenshot
} from './videoSessionCaptureMutations';
import type { VideoCaptureMutationTransaction } from './videoCaptureMutationTypes';
import {
  finalizeVideoSessionStart,
  initializeVideoSessionEnvironment,
  watchVideoSessionPreferences
} from './videoSessionBootstrap';
import { createVideoSessionRuntimeOperationContext } from './videoSessionRuntimeOperationContext';
import {
  ensureVideoSessionCaptureHighlight,
  getVideoSessionFragmentElement,
  syncVideoSessionPanel
} from './videoSessionPanelState';
import {
  handleVideoSessionVideoElementChange,
  refreshVideoSessionContext
} from './videoSessionContextRefresh';
import { createVideoSessionPlatformContext } from './videoSessionPlatformContext';
import type { PendingSelectionTracker } from './pendingSelectionTracker';
import type { ShadowSelectionBridge } from './shadowSelectionBridge';
import type { FragmentHighlightCoordinator } from './fragmentHighlightCoordinator';
import type { SelectionCaptureController } from './selectionCaptureController';
import type { VideoSessionLifecycle } from './sessionLifecycle';
import type { VideoSessionExporter } from './videoSessionExporter';
import type { VideoFragmentSelectionController } from './videoFragmentSelectionController';
import type { VideoSessionPlatformController } from './sessionPlatformController';
import type { VideoSessionDomController } from './sessionDom';
import type { VideoSessionControllers } from './videoSessionControllers';
import { ContentExportDestinationState } from '../shared/exportDestinationState';
import type { ClipPayload } from '../../shared/types';
import { VideoCommentEditorPlaybackController } from './videoCommentEditorPlaybackController';
import { VideoScreenshotPreparationCoordinator } from './videoScreenshotPreparationCoordinator';
import {
  applyVideoSessionCommentDrafts,
  countRequestedDraftScreenshots
} from './videoSessionDraftSync';
import { createVideoSessionDestinationPayload } from './videoSessionDestinationPayload';
import {
  missingOriginal,
  setTimestampScreenshotRef,
  trackScreenshotWrite
} from './screenshotIntent';
import { VideoSessionMutationCoordinator } from './videoSessionMutationCoordinator';
import { emitVideoUsageEvent } from './videoCaptureMutationTransaction';
import { acquireDocumentMutationHub } from '../runtime/documentMutationHub';
export class VideoSession {
  private readonly state = new VideoSessionState(DEFAULT_HIGHLIGHT_THEME);
  private messages: VideoSessionMessages = DEFAULT_SESSION_MESSAGES;
  private hintManager!: VideoHintManager;
  private fragmentHighlighter!: FragmentHighlighter;
  private pendingSelection!: PendingSelectionTracker;
  private shadowSelectionBridge!: ShadowSelectionBridge;
  private fragmentHighlightCoordinator!: FragmentHighlightCoordinator;
  private selectionCaptureController!: SelectionCaptureController;
  private fragmentSelectionController!: VideoFragmentSelectionController;
  private lifecycle!: VideoSessionLifecycle;
  private exporter!: VideoSessionExporter;
  private platformController!: VideoSessionPlatformController;
  private dom!: VideoSessionDomController;
  private readonly destinationState: ContentExportDestinationState;
  private readonly commentEditorPlayback: VideoCommentEditorPlaybackController;
  private readonly screenshotPreparation: VideoScreenshotPreparationCoordinator;
  private draftController!: VideoSessionControllers['draftController'];
  private persistPreparedScreenshotCache:
    | VideoSessionControllers['persistPreparedScreenshot']
    | null = null;
  private readonly mutationCoordinator: VideoSessionMutationCoordinator;
  private controllersReadyPromise: Promise<void> | null = null;
  private isCleaningUp = false;
  private get operationContext() {
    return createVideoSessionRuntimeOperationContext({
      session: this,
      doc: this.doc,
      state: this.state,
      dependencies: this.dependencies,
      dom: this.dom,
      exporter: this.exporter,
      fragmentHighlighter: this.fragmentHighlighter,
      fragmentHighlightCoordinator: this.fragmentHighlightCoordinator,
      shadowSelectionBridge: this.shadowSelectionBridge,
      pendingSelection: this.pendingSelection,
      selectionCaptureController: this.selectionCaptureController,
      fragmentSelectionController: this.fragmentSelectionController,
      lifecycle: this.lifecycle,
      platformController: this.platformController,
      hintManager: this.hintManager,
      messages: this.messages,
      destinationState: this.destinationState,
      commentEditorPlayback: this.commentEditorPlayback,
      screenshotPreparation: this.screenshotPreparation,
      applyHint: (state: VideoHintState) => this.applyHint(state),
      syncPanel: () => this.syncPanel(),
      runCaptureMutation: <Result>(transaction: VideoCaptureMutationTransaction<Result>) =>
        this.mutationCoordinator.runCaptureMutation(transaction),
      ensureCaptureHighlight: (capture: VideoFragmentCapture) =>
        this.ensureCaptureHighlight(capture),
      resumeExport: (action) => void this.finish(action),
      drafts: this.draftController
    });
  }
  constructor(
    private readonly doc: Document,
    private readonly dependencies: VideoSessionDependencies
  ) {
    this.destinationState = new ContentExportDestinationState(
      this.dependencies.optionsRepository,
      () => this.createDestinationPayload(),
      this.dependencies.optionsPageUrl
    );
    this.mutationCoordinator = new VideoSessionMutationCoordinator(this.state);
    this.commentEditorPlayback = new VideoCommentEditorPlaybackController({
      doc: this.doc,
      videoRepository: this.dependencies.videoRepository,
      findVideoElement: () => this.state.videoElement
    });
    this.screenshotPreparation = new VideoScreenshotPreparationCoordinator({
      doc: this.doc,
      getCaptures: () => this.getTimestampCaptures(),
      getCurrentPart: () => this.state.currentPart,
      getVisibleVideo: () => this.state.captureVideo,
      captureFrame: this.dependencies.captureVideoFrameScreenshot,
      captureVisibleFrame: this.dependencies.captureVisibleVideoFrameScreenshot,
      onScreenshotPrepared: (capture, screenshot) => {
        trackScreenshotWrite(screenshot, this.persistPreparedScreenshot(capture, screenshot));
      },
      syncPanel: () => this.syncPanel()
    });
  }

  private async ensureControllers(suppressDraftDestinationRestore = false): Promise<void> {
    if (this.controllersReadyPromise) {
      return this.controllersReadyPromise;
    }

    this.controllersReadyPromise = import('./videoSessionControllers')
      .then(({ createVideoSessionControllers }) => {
        const documentMutationHub = acquireDocumentMutationHub(this.doc);
        const controllers: VideoSessionControllers = createVideoSessionControllers({
          doc: this.doc,
          documentMutationHub,
          dependencies: this.dependencies,
          state: this.state,
          destinationState: this.destinationState,
          suppressDraftDestinationRestore,
          getMessages: () => this.messages,
          readCleanupState: () => ({
            isCleaningUp: this.isCleaningUp,
            shouldTrackSavingState: !this.mutationCoordinator.hasPendingMutations()
          }),
          onDraftScreenshotHydrationStart: () =>
            this.screenshotPreparation.suspendPendingRequests(),
          onDraftScreenshotHydrated: () => syncHydratedVideoPanel(this.operationContext),
          onDraftScreenshotHydrationSettled: ({ isCurrent }) => {
            this.screenshotPreparation.resumePendingRequests();
            if (isCurrent) {
              this.screenshotPreparation.requestPendingScreenshots();
              showMissingScreenshot(this.operationContext);
            }
          },
          createPlatformContext: (sharedDocumentMutationHub) =>
            createVideoSessionPlatformContext({
              doc: this.doc,
              fragmentHighlighter: this.fragmentHighlighter,
              fragmentHighlightCoordinator: this.fragmentHighlightCoordinator,
              shadowSelectionBridge: this.shadowSelectionBridge,
              documentMutationHub: sharedDocumentMutationHub
            }),
          getDocumentSelection: () => getVideoDocumentSelection(this.doc),
          isRangeInsideUi: (range) => isVideoRangeInsideUi(range),
          ensureCaptureHighlight: (capture) => this.ensureCaptureHighlight(capture),
          onSelectionAccepted: ({ selectedHtml, selectedText, range }) => {
            this.ingestTextCapture(selectedHtml, selectedText, '', range ?? undefined);
          },
          findVideoElement: () => {
            const root =
              this.state.platform === 'bilibili'
                ? findVideoControlObserverRoot(this.doc, this.doc.location.href)
                : null;
            return (root ?? this.doc).querySelector<HTMLVideoElement>(
              'video:not([data-aiob-frame-copy])'
            );
          },
          handleUrlChange: () => void this.handleUrlChange(),
          handleVideoElementChange: (element) => this.handleVideoElementChange(element)
        });
        this.fragmentHighlighter = controllers.fragmentHighlighter;
        this.hintManager = controllers.hintManager;
        this.pendingSelection = controllers.pendingSelection;
        this.shadowSelectionBridge = controllers.shadowSelectionBridge;
        this.fragmentHighlightCoordinator = controllers.fragmentHighlightCoordinator;
        this.selectionCaptureController = controllers.selectionCaptureController;
        this.fragmentSelectionController = controllers.fragmentSelectionController;
        this.lifecycle = controllers.lifecycle;
        this.exporter = controllers.exporter;
        this.platformController = controllers.platformController;
        this.dom = controllers.dom;
        this.draftController = controllers.draftController;
        this.persistPreparedScreenshotCache = controllers.persistPreparedScreenshot;
      })
      .finally(() => {
        this.controllersReadyPromise = null;
      });

    return this.controllersReadyPromise;
  }

  async start(options: VideoSessionStartOptions = {}): Promise<void> {
    if (isVideoSessionActive(this.doc)) {
      await this.ensureControllers();
      this.applyHint('ready');
      return;
    }
    await this.ensureControllers(options.destinationBootstrap !== undefined);
    this.isCleaningUp = false;
    const assertRestorePage = () =>
      assertSessionDraftRestorePage(this.dependencies.initialClaimedDraft, this.doc.location.href);
    try {
      await this.dom.waitForDocumentReady();
      await this.commentEditorPlayback.start();
      assertRestorePage();
      registerVideoSession(this, this.doc);

      await initializeVideoSessionEnvironment({
        doc: this.doc,
        state: this.state,
        dom: this.dom,
        interactionHandlers: {
          onMouseDown: (event) => {
            this.releasePlaybackEditLeaseOnOutsidePointer(event);
            this.fragmentSelectionController.handleMouseDown(event);
          },
          onKeyDown: (event) => this.fragmentSelectionController.handleKeyDown(event),
          onKeyUp: (event) => this.fragmentSelectionController.handleKeyUp(event),
          onWindowBlur: () => {
            this.commentEditorPlayback.reset({ preserveTransactions: true });
            this.fragmentSelectionController.handleWindowBlur();
          }
        },
        selectionCaptureController: this.selectionCaptureController,
        refreshHint: () => this.dom.refreshHint(this.state),
        updateMessages: (messages) => {
          this.messages = messages;
        },
        updatePanelTexts: (panelMessages) => {
          this.dom.updateTexts(panelMessages);
        }
      });

      await watchVideoSessionPreferences(this.operationContext, this.applyHighlightTheme);
      await finalizeVideoSessionStart({
        state: this.state,
        dom: this.dom,
        getMessages: () => this.messages,
        initialCollapsed: Boolean(options.initialCollapsed),
        destinationState: this.destinationState,
        destinationBootstrap: options.destinationBootstrap,
        lifecycle: this.lifecycle,
        fragmentHighlightCoordinator: this.fragmentHighlightCoordinator,
        assertRestorePage,
        panelCallbacks: {
          notebook: createVideoNotebook(
            () => this.operationContext,
            (id) => void this.toggleCaptureScreenshot(id),
            () => this.mutationCoordinator.waitForIdle()
          ),
          onAddCapture: (source) => this.handleAddCapture(source),
          onFinish: () => this.finish(),
          onCancel: (source) => this.cancel(source),
          onSelectDestination: (id) => this.selectDestination(id),
          onDeleteCapture: (id) => removeVideoSessionCapture(this.operationContext, id),
          onSubmitCaptureEdit: (id, comment) =>
            submitVideoSessionCaptureEdit(this.operationContext, id, comment),
          onToggleScreenshot: (id) => void this.toggleCaptureScreenshot(id),
          onFocusCapture: (id) => focusVideoSessionCapture(this.operationContext, id),
          onCaptureEditorFocus: (id) => this.commentEditorPlayback.beginCommentEditorLease(id),
          onCaptureEditorBlur: (id, scope) => {
            if (scope === 'outside-panel') {
              this.commentEditorPlayback.releaseCommentEditorLease(id);
            }
          },
          onCaptureEditorCancel: (id) => this.commentEditorPlayback.releaseForCapture(id, false),
          onCommentDraftChange: (drafts) => {
            if (this.state.ending || this.state.disconnected) return;
            applyVideoSessionCommentDrafts(this.state, drafts);
            void this.draftController.scheduleSave().catch((error) => {
              console.warn('[VideoSession] Failed to save comment draft:', error);
              this.applyHint(
                isDraftTooLarge(error instanceof Error ? error : undefined)
                  ? 'draftTooLarge'
                  : 'draftFailure'
              );
            });
          }
        },
        applyHint: (state) => this.applyHint(state),
        refreshContext: () => this.refreshContext()
      });
      this.draftController.bindPersistence();
      this.screenshotPreparation.requestPendingScreenshots();
      await this.destinationState.startWatching((preview) => this.dom.updateDestination(preview));
      assertRestorePage();
    } catch (error) {
      await this.cleanup();
      throw error;
    }

    if (this.state.exportAttempt) showVideoExportRecovery(this.operationContext);
    else showMissingScreenshot(this.operationContext);
    beginVideoSessionAnalytics(this.operationContext);
  }

  private async handleUrlChange(): Promise<void> {
    const { state, draftController } = this;
    if (state.switchingVideo || state.ending || state.disconnected) return;
    if (draftController.isTrackingPageUrl(this.doc.location.href)) return this.refreshContext();

    // A navigation can arrive between a mutation's optimistic apply and
    // its commit. Finish that transaction and hand off the old draft first.
    state.switchingVideo = true;
    try {
      await this.mutationCoordinator.waitForIdle();
      if (state.ending || state.disconnected) return;
      if (
        !draftController.isTrackingPageUrl(this.doc.location.href) &&
        (await draftController.flushNow('restorable')) === 'failure'
      ) {
        this.applyHint('failure');
        return;
      }
      if (state.ending || state.disconnected) return;
      await this.refreshContext();
    } finally {
      state.switchingVideo = false;
    }
    // Use the latest location if another navigation occurred during restore.
    if (state.videoUrl !== this.doc.location.href) return this.handleUrlChange();
    this.platformController.updateVideoContext();
    this.syncPanel();
    this.screenshotPreparation.requestPendingScreenshots();
  }

  private handleVideoElementChange(element: HTMLVideoElement | null): void {
    const previous = this.state.videoElement;
    const candidate = this.state.playback.confirmation;
    handleVideoSessionVideoElementChange({
      element,
      state: this.state,
      applyHint: (state) => this.applyHint(state),
      resolveHintState: (videoAvailable, captureCount) =>
        resolveVideoHintState(videoAvailable, captureCount)
    });
    const waiting = this.state.playback.switching;
    this.platformController.observePlayback();
    if (
      waiting !== this.state.playback.switching ||
      (this.state.playback.switching &&
        (previous !== element || candidate?.load !== this.state.playback.confirmation?.load))
    ) {
      this.syncPanel();
      if (!this.state.playback.switching) this.screenshotPreparation.requestPendingScreenshots();
    }
    this.screenshotPreparation.handleVideoElementChange(element);
  }

  private async refreshContext(): Promise<void> {
    const result = await refreshVideoSessionContext({
      platformController: this.platformController,
      applyHint: (state) => this.applyHint(state),
      syncPanel: () => this.syncPanel(),
      fragmentHighlightCoordinator: this.fragmentHighlightCoordinator
    });
    this.draftController.updateActivePageUrl(this.state.videoUrl);
    if (result.restoreSource === 'legacy') {
      applyVideoSessionCommentDrafts(this.state, {}, { hydrateDom: true, dom: this.dom });
      void this.draftController.scheduleSave();
      this.screenshotPreparation.requestPendingScreenshots();
      await this.refreshDestinationPreview();
      return;
    }
    if (result.restoreSource === 'none') {
      if (!this.state.captures.length) {
        applyVideoSessionCommentDrafts(this.state, {}, { hydrateDom: true, dom: this.dom });
      }
    }
    this.screenshotPreparation.requestPendingScreenshots();
    await this.refreshDestinationPreview();
  }

  private async refreshDestinationPreview(): Promise<void> {
    this.dom.updateDestination(await this.destinationState.refresh());
  }

  private releasePlaybackEditLeaseOnOutsidePointer(event: MouseEvent): void {
    if (this.dom.isEventInsidePanel(event)) {
      return;
    }
    this.commentEditorPlayback.releaseAll(true);
  }

  private async selectDestination(id: string): Promise<void> {
    if (this.state.ending || this.state.disconnected) return;
    this.destinationState.select(id);
    await this.refreshDestinationPreview();
    this.draftController.syncCommentDrafts();
    await this.draftController.scheduleSave();
  }

  private getTimestampCaptures(): VideoTimestampCapture[] {
    return this.state.captures.filter(
      (capture): capture is VideoTimestampCapture => capture.kind === 'timestamp'
    );
  }

  private createDestinationPayload(): ClipPayload {
    return createVideoSessionDestinationPayload(this.state, this.doc.location.href, this.doc.title);
  }

  private async persistPreparedScreenshot(
    capture: VideoTimestampCapture,
    screenshot: NonNullable<VideoTimestampCapture['screenshot']>
  ): Promise<void> {
    const persistPreparedScreenshotCache = this.persistPreparedScreenshotCache;
    if (!persistPreparedScreenshotCache) return;

    let saveResult;
    try {
      saveResult = await persistPreparedScreenshotCache(capture.id, screenshot);
    } catch (error) {
      console.warn('[VideoSession] Failed to persist prepared screenshot:', error);
      return;
    }
    if (saveResult.status !== 'saved') {
      if (this.dependencies.screenshotCacheRepository?.requiresReload && !this.state.exportAttempt)
        showSessionExportNotice(this.doc, 'video', 'videoCacheReloadRequired');
      console.debug('[VideoSession] Skipped prepared screenshot cache persistence:', saveResult);
      return;
    }

    if (capture.screenshot !== screenshot) return;

    setTimestampScreenshotRef(capture, saveResult.ref);
    try {
      await this.draftController.scheduleSave();
    } catch (error) {
      console.warn('[VideoSession] Failed to schedule screenshot ref draft save:', error);
      return;
    }

    emitVideoUsageEvent(this.dependencies, 'video_screenshot_captured', {
      screenshot_count_bucket: bucketCount(countRequestedDraftScreenshots(this.state.captures))
    });
  }

  ingestTextCapture(
    selectedHtml: string,
    selectedText: string,
    comment: string,
    selectionRange?: Range
  ): void {
    ingestVideoSessionTextCapture(
      this.operationContext,
      selectedHtml,
      selectedText,
      comment,
      selectionRange
    );
  }

  isPartSwitching(): boolean {
    if (
      !this.state.switchingVideo &&
      (this.state.platform !== 'bilibili' || resolveCaptureVideo(this.operationContext))
    )
      return false;
    this.dom.expandPanel();
    return true;
  }

  async addCurrentTimestamp(
    source: VideoAddCaptureSource = 'button',
    options: VideoSessionAddCaptureOptions = {}
  ): Promise<boolean> {
    const saved = await this.handleAddCapture(source, options);
    if (!saved && source === 'note-input' && !this.state.disconnected) this.dom.expandPanel();
    return saved !== undefined;
  }

  async toggleCaptureScreenshot(id: string): Promise<void> {
    if (this.state.ending || this.state.disconnected) return;
    this.screenshotPreparation.cacheRequestedScreenshot(id);
    const missing = this.getTimestampCaptures().some((c) => c.id === id && missingOriginal(c));
    if (missing && this.dependencies.screenshotCacheRepository?.requiresReload) return;
    await toggleVideoSessionCaptureScreenshot(this.operationContext, id);
    if (missing) clearMissingScreenshotNotice(this.operationContext);
  }

  private async handleAddCapture(
    source: VideoAddCaptureSource = 'button',
    options: VideoSessionAddCaptureOptions = {}
  ): Promise<string | undefined> {
    const pauseVideo = options.pauseVideo ?? source === 'note-input';
    const input = { ...options, pauseVideo };
    const capture = await handleVideoSessionAddCapture(this.operationContext, input);
    if (capture && pauseVideo && options.beginEditing !== false) {
      this.commentEditorPlayback.markAddNoteTransaction(capture.id);
    }
    return capture?.id;
  }

  private applyHighlightTheme = (theme: ReaderHighlightTheme): void => {
    applyVideoSessionHighlightTheme(this.state, this.fragmentHighlighter, theme);
  };

  private syncPanel(): void {
    syncVideoSessionPanel({
      dom: this.dom,
      state: this.state,
      getFragmentElement: (capture) => this.getFragmentElement(capture),
      applyHint: (state) => this.applyHint(state)
    });
  }

  private getFragmentElement(capture: VideoFragmentCapture): HTMLElement | null {
    return getVideoSessionFragmentElement({
      capture,
      fragmentHighlighter: this.fragmentHighlighter,
      ensureCaptureHighlight: (nextCapture) => this.ensureCaptureHighlight(nextCapture)
    });
  }

  private ensureCaptureHighlight(capture: VideoFragmentCapture): void {
    ensureVideoSessionCaptureHighlight({
      capture,
      fragmentHighlighter: this.fragmentHighlighter,
      restoreHighlight: (nextCapture) => this.state.platformAdapter?.restoreHighlight(nextCapture)
    });
  }

  private applyHint(state: VideoHintState): void {
    this.dom.applyHint(state, this.state);
  }

  suspendForReload(): void {
    this.state.disconnected = true;
    this.state.ending = true;
    this.draftController?.suspend();
    this.lifecycle?.stop();
    this.selectionCaptureController?.stop();
    this.fragmentHighlightCoordinator?.stop();
    this.screenshotPreparation.dispose();
    this.destinationState.dispose();
    this.state.stopOptionsWatcher?.();
    this.state.stopLanguageWatcher?.();
  }

  private readonly runEnding = createSessionEndingCoordinator({
    state: this.state,
    waitForIdle: () => this.mutationCoordinator.waitForIdle(),
    comments: () => this.draftController.syncCommentDrafts(),
    submit: (id, comment) => commitVideoSessionCaptureEdit(this.operationContext, id, comment),
    hasPendingFinalization: () =>
      !this.isCleaningUp && (this.state.exportDispatched || this.draftController.isTerminalPending),
    present: (mode) => setSessionPanelRecovery(this.doc, 'video', mode),
    onError: (error) => {
      console.warn('[VideoSession] Failed to close session:', error);
      this.applyHint('failure');
    }
  });

  private readonly cleanupAfterEnding = (): void => void this.cleanup();
  private finish(recovery?: SessionExportRecoveryAction): Promise<void> {
    if (this.state.switchingVideo) return Promise.resolve();
    const finish = () => finishVideoSession(this.operationContext, this.cleanupAfterEnding);
    return this.runEnding(finish, { recovery });
  }

  private cancel(source?: 'button'): void {
    if (this.state.switchingVideo) return;
    void this.runEnding(() =>
      cancelVideoSession(this.operationContext, this.cleanupAfterEnding, source)
    );
  }

  private cleanup(): Promise<void> | undefined {
    if (this.isCleaningUp) {
      return;
    }
    this.isCleaningUp = true;
    this.destinationState.dispose();
    this.screenshotPreparation.dispose();
    const disposeDraft = this.draftController.dispose().catch((error) => {
      console.warn('[VideoSession] Failed to dispose draft persister:', error);
    });
    this.commentEditorPlayback.dispose();
    cleanupVideoSession(this.operationContext);
    return disposeDraft;
  }
}
