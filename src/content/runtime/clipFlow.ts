import { normalizeToAppError } from '../../shared/errors';
import type { ClipAnalyticsSession } from './clipFlowAnalytics';
import type {
  ClipAnalyticsSource,
  ClipFlowHandlers,
  ClipFlowResult,
  InitClipFlowOptions
} from './clipFlowTypes';
import {
  handleAutoSelectionClip,
  handleModifierKey,
  handlePrimaryMouseDown,
  handleWindowBlur
} from './autoSelectionTrigger';

export type {
  ClipFlowHandlers,
  InitClipFlowOptions,
  VideoSelectionController
} from './clipFlowTypes';

let queuedClipAnalyticsSource: ClipAnalyticsSource | null = null;

export function queueNextClipAnalyticsSource(source: ClipAnalyticsSource): void {
  queuedClipAnalyticsSource = source;
}

export function initClipFlow(options: InitClipFlowOptions): ClipFlowHandlers {
  const {
    document: doc,
    messaging,
    runtimeState,
    selectionTracker,
    selectionController,
    extractorRegistry,
    showSupportProgress
  } = options;

  async function handleClip(): Promise<void> {
    const url = location.href;
    const clipMode = runtimeState.getClipMode();
    const source = queuedClipAnalyticsSource ?? 'unknown';
    queuedClipAnalyticsSource = null;
    let analytics: ClipAnalyticsSession | undefined;
    try {
      const { createClipAnalyticsSession } = await import('./clipFlowAnalytics');
      analytics = createClipAnalyticsSession({ clipMode, document: doc, messaging, source, url });
    } catch {
      // Analytics must not block clipping if the lazy telemetry chunk cannot load.
    }
    if (clipMode !== 'selection') {
      showSupportProgress?.({
        value: 8,
        message: {
          key: 'supportProgressPreparingPageClip',
          fallback: 'Preparing page clip'
        }
      });
    }
    analytics?.emitStarted();

    try {
      let result: ClipFlowResult | undefined;
      let reopen: (() => Promise<ClipFlowResult | null>) | undefined;

      if (clipMode === 'selection') {
        const { prepareSelectionClip } = await import('./clipFlowSelection');
        const promptLifecycle = {
          ...analytics?.createSelectionPromptLifecycle(),
          onRetryAvailable: (retry: () => Promise<ClipFlowResult | null>) => {
            reopen = retry;
          }
        };
        result = await prepareSelectionClip(
          doc,
          url,
          runtimeState,
          selectionTracker,
          selectionController,
          showSupportProgress,
          promptLifecycle
        );
        if (!result) {
          return;
        }
      } else {
        result = await extractorRegistry.extract({ url, document: doc });
      }

      const { sendClipResult } = await import('./clipFlowDispatch');
      while (result) {
        analytics?.emitExtractionCompleted(result);
        const saveResult = await sendClipResult(messaging, result, url);
        if (saveResult.success) break;
        showSupportProgress?.({ value: 100, variant: 'failure', message: saveResult.message });
        if (clipMode !== 'selection' && saveResult.code === 'FOLDER_REVIEW' && !reopen) {
          const { createClipperDialogPromptGateway } = await import('./clipFlowSelection');
          const page: ClipFlowResult & { markdown: string } = {
            ...result,
            markdown: result.markdown ?? ''
          };
          let comment = '';
          reopen = async (): Promise<ClipFlowResult | null> => {
            const choice = await createClipperDialogPromptGateway().requestSelectionAction({
              selectedText: doc.title,
              readerModeBehavior: 'start',
              allowReaderMode: false,
              initialComment: comment,
              pagePayload: { ...page, meta: page.meta ?? {} }
            });
            if (choice.action !== 'clip' || !choice.destination) return null;
            comment = choice.comment;
            return {
              ...page,
              markdown: comment ? page.markdown + '\n\n' + comment : page.markdown,
              meta: { ...page.meta, exportDestination: choice.destination }
            };
          };
        }
        if (!reopen) break;
        // Reopen the editor, never send again without another explicit submission.
        result = (await reopen()) ?? undefined;
      }
    } catch (error) {
      const appError = normalizeToAppError(error, {
        code: 'CONTENT_CLIP_FAILURE',
        domain: 'content',
        userMessageDescriptor: { key: 'clipFailed' },
        context: { url, mode: clipMode }
      });
      analytics?.emitExtractionFailed(appError);
      const { emitClipError } = await import('./clipFlowDispatch');
      await emitClipError(messaging, appError);
    }
  }

  const handleSelectionChange = (): void => {
    selectionTracker.handleSelectionChange();
  };

  const handleSelectStart = (_event: Event): void => {
    selectionTracker.handleSelectStart();
  };

  return {
    handleClip,
    handleAutoSelectionClip: (event) =>
      runtimeState.withSelectionConfig(() =>
        handleAutoSelectionClip(
          doc,
          runtimeState,
          selectionTracker,
          () => {
            queueNextClipAnalyticsSource(
              runtimeState.getFragmentClipperConfig().selectionTriggerMode === 'modifier'
                ? 'shortcut'
                : 'unknown'
            );
            return handleClip();
          },
          event
        )
      ),
    handleModifierKey: (event) => handleModifierKey(runtimeState, event),
    handleWindowBlur: () => handleWindowBlur(runtimeState),
    handlePrimaryMouseDown: (event) => handlePrimaryMouseDown(runtimeState, event),
    handleSelectionChange,
    handleSelectStart
  };
}
