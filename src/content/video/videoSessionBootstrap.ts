import type { CompleteOptions, ReaderHighlightTheme } from '@shared/types/options';
import { normalizeFragmentConfig } from '../clipper/services/fragmentConfig';
import { resolveHighlightTheme } from './fragmentHighlighter';
import type { VideoSessionOperationContext } from './videoSessionOperationContext';
import { ensureContentI18n, subscribeContentI18n } from '../i18n/context';
import type { VideoSessionState } from './sessionState';
import type { VideoSessionDomController, VideoSessionDomListenerHandlers } from './sessionDom';
import type { VideoSessionMessages } from './sessionMessages';
import type { VideoSessionLifecycle } from './sessionLifecycle';
import type { FragmentHighlightCoordinator } from './fragmentHighlightCoordinator';
import type { SelectionCaptureController } from './selectionCaptureController';
import type { VideoHintState } from './videoHintManager';
import type { VideoPanelCallbacks } from './application/videoPanelModel';
import type { VideoDestinationBootstrap } from './application/videoSessionPort';
import type { ContentExportDestinationState } from '../shared/exportDestinationState';
import type { ExportDestinationSurfacePreview } from '@ui/stitch-runtime';
import { mapVideoSessionMessages } from './sessionLocalization';

export async function initializeVideoSessionEnvironment(args: {
  doc: Document;
  state: VideoSessionState;
  dom: VideoSessionDomController;
  interactionHandlers: VideoSessionDomListenerHandlers;
  selectionCaptureController: SelectionCaptureController;
  refreshHint: () => void;
  updateMessages: (messages: VideoSessionMessages) => void;
  updatePanelTexts: (messages: VideoSessionMessages['panel']) => void;
}): Promise<void> {
  await ensureContentI18n(args.doc);
  args.state.stopLanguageWatcher?.();
  args.state.stopLanguageWatcher = subscribeContentI18n((resource) => {
    const messages = mapVideoSessionMessages(resource.messages);
    args.updateMessages(messages);
    args.updatePanelTexts(messages.panel);
    args.refreshHint();
  });
  args.dom.registerInteractionHandlers(args.interactionHandlers);
  args.selectionCaptureController.start();
}

export async function finalizeVideoSessionStart(args: {
  state: VideoSessionState;
  dom: VideoSessionDomController;
  getMessages: () => VideoSessionMessages;
  initialCollapsed?: boolean;
  destinationState: Pick<ContentExportDestinationState, 'applyMetadata' | 'refresh'>;
  destinationBootstrap: VideoDestinationBootstrap | undefined;
  lifecycle: VideoSessionLifecycle;
  fragmentHighlightCoordinator: FragmentHighlightCoordinator;
  assertRestorePage?: () => void;
  panelCallbacks: VideoPanelCallbacks;
  applyHint: (state: VideoHintState) => void;
  refreshContext: () => Promise<void>;
}): Promise<void> {
  const initialDestination = await prepareVideoSessionDestinationBootstrap(
    args.destinationState,
    args.destinationBootstrap
  );
  args.assertRestorePage?.();

  args.dom.mountPanel(args.panelCallbacks, args.getMessages().panel, {
    initialCollapsed: Boolean(args.initialCollapsed),
    ...(initialDestination ? { initialDestination } : {})
  });
  args.applyHint('noVideo');

  await args.refreshContext();
  args.assertRestorePage?.();

  args.lifecycle.start();

  args.fragmentHighlightCoordinator.ensureStartedForFragments();
  if (args.state.captures.some((capture) => capture.kind === 'fragment')) {
    args.fragmentHighlightCoordinator.scheduleRestore();
  }

  console.info('[VideoSession] Panel mounted and session ready.');
}

export async function prepareVideoSessionDestinationBootstrap(
  state: Pick<ContentExportDestinationState, 'applyMetadata' | 'refresh'>,
  bootstrap: VideoDestinationBootstrap | undefined
): Promise<ExportDestinationSurfacePreview | undefined> {
  if (!bootstrap) return undefined;
  if (bootstrap.provenance === 'explicit') state.applyMetadata(bootstrap.destination);
  return state.refresh();
}

export async function watchVideoSessionPreferences(
  context: VideoSessionOperationContext,
  applyHighlightTheme: (theme: ReaderHighlightTheme) => void
): Promise<void> {
  const { state, dependencies, fragmentHighlightCoordinator, fragmentSelectionController } =
    context;
  state.stopOptionsWatcher?.();
  let active = true;
  let receivedOptions = false;
  const applyOptions = (options: CompleteOptions) => {
    const previousConfig = state.fragmentConfig;
    const config = normalizeFragmentConfig(options.fragmentClipper);
    state.fragmentConfig = config;
    if (
      previousConfig?.selectionTriggerMode !== config.selectionTriggerMode ||
      previousConfig.selectionModifierKeys[0] !== config.selectionModifierKeys[0]
    ) {
      fragmentSelectionController.handleWindowBlur();
    }
    const theme = resolveHighlightTheme(options.readingSession?.highlightTheme);
    if (state.highlightTheme === theme) return;
    state.highlightTheme = theme;
    applyHighlightTheme(theme);
    fragmentHighlightCoordinator.scheduleRestore();
  };
  const unsubscribe = dependencies.optionsRepository.onChange((options) => {
    if (!active) return;
    receivedOptions = true;
    applyOptions(options);
  });
  state.stopOptionsWatcher = () => {
    active = false;
    unsubscribe();
  };

  if (receivedOptions) return;
  try {
    const options = await dependencies.optionsRepository.get();
    if (active && !receivedOptions) applyOptions(options);
  } catch (error) {
    console.warn('[VideoSession] Failed to load initial preferences:', error);
  }
}
