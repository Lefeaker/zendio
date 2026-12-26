import type { VideoPlatformContext } from './platforms';
import type { VideoFragmentCapture } from './types';
import type { VideoSessionDependencies } from './sessionTypes';
import { createSessionDraftPageKey } from '@shared/sessionDrafts';
import type { ContentExportDestinationState } from '../shared/exportDestinationState';
import { FragmentHighlighter } from './fragmentHighlighter';
import { PendingSelectionTracker } from './pendingSelectionTracker';
import { ShadowSelectionBridge } from './shadowSelectionBridge';
import { FragmentHighlightCoordinator } from './fragmentHighlightCoordinator';
import { SelectionCaptureController } from './selectionCaptureController';
import { VideoSessionLifecycle } from './sessionLifecycle';
import { VideoSessionExporter } from './videoSessionExporter';
import type { VideoSessionMessages } from './sessionMessages';
import { VideoHintManager } from './videoHintManager';
import { VideoFragmentSelectionController } from './videoFragmentSelectionController';
import { VideoSessionState } from './sessionState';
import { VideoSessionPlatformController } from './sessionPlatformController';
import { VideoSessionDomController } from './sessionDom';
import { VideoSessionDraftController } from './videoSessionDraftController';
import type { VideoCaptureScreenshot } from './types';
import type {
  VideoScreenshotCacheRepository,
  VideoScreenshotCacheSaveResult
} from '../../shared/videoScreenshotCache/contracts';
import { emitVideoUsageEvent } from './videoCaptureMutationTransaction';
import type { DocumentMutationHubApi } from '../runtime/documentMutationTypes';

export interface VideoSessionControllers {
  fragmentHighlighter: FragmentHighlighter;
  hintManager: VideoHintManager;
  pendingSelection: PendingSelectionTracker;
  shadowSelectionBridge: ShadowSelectionBridge;
  fragmentHighlightCoordinator: FragmentHighlightCoordinator;
  selectionCaptureController: SelectionCaptureController;
  fragmentSelectionController: VideoFragmentSelectionController;
  lifecycle: VideoSessionLifecycle;
  exporter: VideoSessionExporter;
  platformController: VideoSessionPlatformController;
  dom: VideoSessionDomController;
  draftController: VideoSessionDraftController;
  persistPreparedScreenshot: (
    captureId: string,
    screenshot: VideoCaptureScreenshot
  ) => Promise<VideoScreenshotCacheSaveResult>;
}

const SCREENSHOT_CACHE_UNAVAILABLE_RESULT: VideoScreenshotCacheSaveResult = {
  status: 'skipped',
  reason: 'serialize-failed',
  error: 'VIDEO_SCREENSHOT_CACHE_REPOSITORY_UNAVAILABLE'
};

function createUnavailableVideoScreenshotCacheRepository(): VideoScreenshotCacheRepository {
  return {
    save: () => Promise.resolve(SCREENSHOT_CACHE_UNAVAILABLE_RESULT),
    load: () => Promise.reject(new Error('VIDEO_SCREENSHOT_CACHE_REPOSITORY_UNAVAILABLE')),
    remove: () => Promise.resolve(undefined),
    removeMany: () => Promise.resolve(undefined),
    pruneExpired: () => Promise.resolve(undefined),
    pruneToLimits: () => Promise.resolve(undefined)
  };
}

export function createVideoSessionControllers(args: {
  doc: Document;
  dependencies: VideoSessionDependencies;
  state: VideoSessionState;
  destinationState: Pick<ContentExportDestinationState, 'metadata' | 'applyMetadata'>;
  suppressDraftDestinationRestore?: boolean;
  getMessages: () => VideoSessionMessages;
  readCleanupState: () => { isCleaningUp: boolean; shouldTrackSavingState: boolean };
  onDraftRestored?: () => void;
  onDraftScreenshotHydrationStart?: () => void;
  onDraftScreenshotHydrated?: () => void;
  onDraftScreenshotHydrationSettled?: ((result: { isCurrent: boolean }) => void) | undefined;
  documentMutationHub: DocumentMutationHubApi;
  createPlatformContext: (documentMutationHub: DocumentMutationHubApi) => VideoPlatformContext;
  getDocumentSelection: () => Selection | null;
  isRangeInsideUi: (range: Range | null) => boolean;
  ensureCaptureHighlight: (capture: VideoFragmentCapture) => void;
  onSelectionAccepted: (payload: {
    selectedHtml: string;
    selectedText: string;
    range?: Range | null;
  }) => void;
  findVideoElement: () => HTMLVideoElement | null;
  handleUrlChange: () => void;
  handleVideoElementChange: (element: HTMLVideoElement | null) => void;
}): VideoSessionControllers {
  const {
    doc,
    dependencies,
    state,
    destinationState,
    suppressDraftDestinationRestore,
    getMessages,
    readCleanupState,
    onDraftRestored,
    onDraftScreenshotHydrationStart,
    onDraftScreenshotHydrated,
    onDraftScreenshotHydrationSettled,
    documentMutationHub,
    createPlatformContext,
    getDocumentSelection,
    isRangeInsideUi,
    ensureCaptureHighlight,
    onSelectionAccepted,
    findVideoElement,
    handleUrlChange,
    handleVideoElementChange
  } = args;

  const fragmentHighlighter = new FragmentHighlighter(doc);
  const hintManager = new VideoHintManager(getMessages);
  const pendingSelection = new PendingSelectionTracker();
  const fragmentHighlightCoordinator = new FragmentHighlightCoordinator({
    documentMutationHub,
    highlighter: fragmentHighlighter,
    getFragments: () =>
      state.captures.filter(
        (capture): capture is VideoFragmentCapture => capture.kind === 'fragment'
      ),
    ensureCaptureHighlight
  });
  const fragmentSelectionController = new VideoFragmentSelectionController(
    {
      doc,
      pendingSelection,
      getFragmentConfig: () => state.fragmentConfig,
      getPlatformAdapter: () => state.platformAdapter
    },
    {
      onSelectionAccepted
    }
  );
  const selectionCaptureController = new SelectionCaptureController({
    doc,
    pendingSelection,
    shouldTrackSelection: () => fragmentSelectionController.shouldTrackSelection(),
    canActivateSelection: (event) => fragmentSelectionController.canActivateSelection(event),
    suppressSelectionCapture: () => state.suppressSelectionCapture,
    isRangeInsideUi,
    getDocumentSelection,
    onSelectionActivated: (payload) =>
      fragmentSelectionController.processActivatedSelection(payload),
    onSelectionCleared: () => {
      // no-op for now; handled by fragment selection controller when needed
    }
  });
  const shadowSelectionBridge = new ShadowSelectionBridge({
    suppressSelectionCapture: () => state.suppressSelectionCapture,
    isSelectionTriggerConfigured: () => fragmentSelectionController.isSelectionTriggerConfigured(),
    getDocumentSelection,
    isRangeInsideUi,
    pendingSelection,
    activatePendingSelection: (event, options) =>
      selectionCaptureController.activatePendingSelection(event, options)
  });
  const lifecycle = new VideoSessionLifecycle(
    {
      doc,
      documentMutationHub,
      locateVideoElement: findVideoElement
    },
    {
      onUrlChange: handleUrlChange,
      onVideoElementChange: handleVideoElementChange
    }
  );
  const exporter = new VideoSessionExporter(dependencies.videoRepository);
  // Production content sessions inject the background-owned client. No-messaging harnesses that
  // need durable screenshot cache behavior must inject a repository explicitly.
  const screenshotCache =
    dependencies.screenshotCacheRepository ?? createUnavailableVideoScreenshotCacheRepository();
  const persistPreparedScreenshot = (
    captureId: string,
    screenshot: VideoCaptureScreenshot
  ): Promise<VideoScreenshotCacheSaveResult> =>
    screenshotCache.save({
      pageKey: createSessionDraftPageKey('video', doc.location.href),
      captureId,
      screenshot
    });
  const dom = new VideoSessionDomController(
    doc,
    dependencies.viewFactory,
    hintManager,
    handleUrlChange
  );
  const draftDestinationState = suppressDraftDestinationRestore
    ? {
        get metadata() {
          return destinationState.metadata;
        },
        applyMetadata: () => undefined
      }
    : destinationState;
  const draftController = new VideoSessionDraftController({
    getMessages,
    doc,
    state,
    destinationState: draftDestinationState,
    storageArea: dependencies.storage.local,
    ...(dependencies.sessionDraftStoragePolicy
      ? { sessionDraftStoragePolicy: dependencies.sessionDraftStoragePolicy }
      : {}),
    ...(dependencies.sessionDraftLeaseOwners
      ? { leaseOwnerRegistry: dependencies.sessionDraftLeaseOwners }
      : {}),
    ...(dependencies.initialClaimedDraft
      ? { initialClaimedDraft: dependencies.initialClaimedDraft }
      : {}),
    screenshotCache,
    dom,
    trackDraftRestoreEvent: (params) =>
      emitVideoUsageEvent(dependencies, 'video_draft_restored', params),
    onScreenshotHydrationStart: onDraftScreenshotHydrationStart,
    onScreenshotHydrationChange: onDraftScreenshotHydrated,
    onScreenshotHydrationSettled: onDraftScreenshotHydrationSettled,
    readCleanupState
  });
  const platformController = new VideoSessionPlatformController({
    doc,
    storage: dependencies.storage.local,
    state,
    createPlatformContext: () => createPlatformContext(documentMutationHub),
    onPartResolved: () => {
      void draftController
        .scheduleSave()
        .catch((error) => console.warn('[VideoSession] Failed to persist resolved part', error));
    },
    onAdapterChange: (adapter) => fragmentHighlightCoordinator.updateAdapter(adapter),
    ensureCaptureHighlight,
    restoreDraftState: async () => {
      const restored = await draftController.restoreDraftState();
      if (restored) {
        onDraftRestored?.();
      }
      return restored;
    },
    onLegacyRestore: (capture) => draftController.handleLegacyRestore(capture)
  });
  dependencies.onInitialDraftAdopted?.();

  return {
    fragmentHighlighter,
    hintManager,
    pendingSelection,
    shadowSelectionBridge,
    fragmentHighlightCoordinator,
    selectionCaptureController,
    fragmentSelectionController,
    lifecycle,
    exporter,
    platformController,
    dom,
    draftController,
    persistPreparedScreenshot
  };
}
