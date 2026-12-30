import { evaluateVaultUrls } from '../services/vaultUrlEvaluation';
import { isUrlBatch } from '../../platform/shared/vaultUrlWorker';
import {
  FETCH_AI_CHAT_IMAGE,
  isAIChatImageFetchRequest
} from '../../shared/types/aiChatImageMessages';
import { handleClipResult } from '../pipelines/clipPipeline';
import {
  dispatchSupportPrompt,
  receiptDestination,
  requestCurrentPageLocalVaultPermission,
  type ClipPipelineDependencies
} from '../pipelines/clipPipelineSupport';
import { handleConnectionTest, handleVaultConnectionTest } from '../pipelines/connectionTest';
import { toConnectionTestPayload } from './connectionTestPayload';
import { notifyClipFailure, notifyExtractionError } from '../services/notifications';
import {
  isClipErrorMessage,
  isClipResultMessage,
  isTestConnectionMessage,
  isTestVaultConnectionMessage
} from '../../shared/types';
import { ClipPayloadSchema } from '../../shared/schemas';
import { createAnalyticsEventAck, isTrackUsageEventMessage } from '../../shared/types/analytics';
import {
  errorHandler,
  isAppError,
  normalizeToAppError,
  notificationErrors
} from '../../shared/errors';
import { trackActivationMilestoneIfNeeded, trackUsageEvent } from '../services/analyticsEvents';
import { processClipPayload, clipProcessingFailureResult } from '../application/clipProcessor';
import {
  createClipSaveFailure,
  ClipAttachmentProgressSchema,
  preserveClipAttachmentProgress
} from '../../shared/types/clipResult';
import { isObjectRecord } from '../../shared/guards';
import { runBestEffortEffect } from '../../shared/errors/bestEffortEffect';
import type { ClipPayload } from '../../shared/types';
import type { MessagePayload } from '../../platform/interfaces/messaging';
import { CAPTURE_VISIBLE_TAB_SCREENSHOT_MESSAGE } from '../../shared/types/videoScreenshotMessages';
import {
  isGetTabContextMessage,
  isOpenOptionsPageMessage,
  isRepositoryContentMessage,
  isTabContextActiveMessage,
  resolveActivationMilestone,
  toMessagePayload,
  toRuntimeMessageSender
} from './runtimeMessageContracts';
import { handleSessionDraftMessage, isSessionDraftMessageCandidate } from './sessionDraftMessages';
import { normalizeSessionDraftStoredValue } from '../../shared/sessionDrafts';
import {
  isOptionsMutationMessageCandidate,
  isUsageStatsMessageCandidate
} from './runtimeMessageContracts';
import type { RuntimeMessageListenerDependencies } from './runtimeMessageDependencies';

export { createRuntimeMessageListenerDependencies } from './runtimeMessageDependencies';
export type { RuntimeMessageListenerDependencies } from './runtimeMessageDependencies';

const INVALID_CLIP_PAYLOAD_ERROR = 'Invalid clip payload received.';
const AI_CHAT_FAILURE_MESSAGES = new Map([
  ['EXTRACTION_AI_CHAT_PARSE_EMPTY', 'errorExtractionAiChatParseEmpty'],
  ['EXTRACTION_AI_CHAT_IMAGES_INCOMPLETE', 'errorExtractionAiChatImagesIncomplete'],
  ['EXTRACTION_AI_CHAT_PARSE_ROLE_INCOMPLETE', 'errorExtractionAiChatParseRoleIncomplete'],
  ['EXTRACTION_AI_CHAT_PREPARATION_INCOMPLETE', 'errorExtractionAiChatPreparationIncomplete']
]);

function toReadingClipPayload(data: Record<string, unknown>) {
  return {
    markdown: data.content,
    title: data.title,
    type: 'clipper',
    meta: {
      url: data.url,
      readerMode: true,
      exportMode: data.exportMode
    }
  };
}

function toVideoClipPayload(data: Record<string, unknown>) {
  return {
    markdown: data.content,
    title: data.title,
    type: 'video',
    meta: {
      url: data.url || data.videoUrl,
      sourceUrl: data.videoUrl || data.url,
      platform: data.platform,
      ...(data.timestampCount !== undefined ? { timestampCount: data.timestampCount } : {}),
      ...(data.attachments ? { attachments: data.attachments } : {}),
      ...(data.attachmentProgress ? { attachmentProgress: data.attachmentProgress } : {}),
      ...(data.exportStartedAt !== undefined ? { exportStartedAt: data.exportStartedAt } : {}),
      ...(data.exportDestination ? { exportDestination: data.exportDestination } : {}),
      ...(typeof data.operationId === 'string' ? { operationId: data.operationId } : {})
    }
  };
}

function parseClipPayloadForBoundary(payload: unknown): ClipPayload | null {
  const parsed = ClipPayloadSchema.safeParse(payload);
  return parsed.success ? (parsed.data as ClipPayload) : null;
}

function clipPayloadValidationFailure(payload: unknown): MessagePayload {
  const progress = ClipAttachmentProgressSchema.safeParse(
    isObjectRecord(payload) && isObjectRecord(payload.meta)
      ? payload.meta.attachmentProgress
      : undefined
  );
  return toMessagePayload(
    preserveClipAttachmentProgress(
      createClipSaveFailure('failed', 'validation', 'prepare'),
      progress.success ? progress.data : undefined
    )
  );
}

async function processRepositoryClipPayload(
  payload: unknown,
  tabId: number | undefined,
  pipeline: ClipPipelineDependencies
): Promise<MessagePayload> {
  const parsedPayload = parseClipPayloadForBoundary(payload);
  if (!parsedPayload) {
    return clipPayloadValidationFailure(payload);
  }

  try {
    const result = await processClipPayload(parsedPayload, {
      requestLocalVaultPermission: (request, signal) =>
        requestCurrentPageLocalVaultPermission(pipeline, tabId, request, signal)
    });
    const destinationLabel = parsedPayload.type === 'video' && receiptDestination(result);
    return {
      success: true,
      outcome: 'saved',
      filePath: result.filePath,
      ...(destinationLabel && { destinationLabel })
    };
  } catch (error) {
    return toMessagePayload(clipProcessingFailureResult(error));
  }
}

async function safeNotifyExtraction(message: string): Promise<void> {
  try {
    await notifyExtractionError(message);
  } catch (error) {
    const appError = notificationErrors.dispatchFailed(
      message,
      { channel: 'clipper.error', title: 'notifyExtractionError' },
      { cause: error }
    );
    await errorHandler.handle(appError, { suppressNotifications: true });
  }
}

async function safeNotifyClipFailure(
  error: Parameters<typeof notifyClipFailure>[0]
): Promise<void> {
  try {
    await notifyClipFailure(error);
  } catch (notifyError) {
    await errorHandler.handle(
      notificationErrors.dispatchFailed(
        typeof error === 'string' ? error : (error.userMessage ?? error.message),
        { channel: 'clipper.error', title: 'notifyClipFailure' },
        { cause: notifyError }
      ),
      { suppressNotifications: true }
    );
  }
}

export function registerRuntimeMessageListener(
  dependencies: RuntimeMessageListenerDependencies
): void {
  const addListener = dependencies.messaging.addListener.bind(dependencies.messaging);
  addListener(async (message, sender) => {
    if (isObjectRecord(message) && message.type === 'ZENDIO_ROUTE_URL') {
      if (!isUrlBatch(message)) return null;
      try {
        return await evaluateVaultUrls(message);
      } catch {
        return null;
      }
    }
    if (isObjectRecord(message) && message.type === FETCH_AI_CHAT_IMAGE) {
      if (!isAIChatImageFetchRequest(message) || !dependencies.fetchAIChatImage)
        throw new Error('AI_CHAT_IMAGE_REQUEST_INVALID');
      return toMessagePayload(await dependencies.fetchAIChatImage(message, sender));
    }
    if (isObjectRecord(message) && message.type === 'ZENDIO_NOTEBOOK_IMAGE') {
      const { handleNotebookImage } = await import('../services/notebookImageCache');
      return toMessagePayload(
        await handleNotebookImage(message, sender, dependencies.sessionDraftStore)
      );
    }
    const storedMessage = normalizeSessionDraftStoredValue(message);
    if (isSessionDraftMessageCandidate(storedMessage)) {
      const result = await handleSessionDraftMessage(
        dependencies.sessionDraftStore,
        storedMessage,
        sender,
        (ownerSender) => dependencies.resolveSessionDraftOwner(ownerSender)
      );
      if (result === undefined) throw new Error('SESSION_DRAFT_REQUEST_INVALID');
      return toMessagePayload(result);
    }
    if (isOptionsMutationMessageCandidate(message)) {
      return dependencies.handleOptionsMutationMessage(message, sender);
    }
    if (isUsageStatsMessageCandidate(message)) {
      return dependencies.handleUsageStatsMessage(message);
    }
    // Handle analytics messages before clip result messages so the generic
    // clip branch cannot swallow other payload shapes that also carry `event`.
    if (isTrackUsageEventMessage(message)) {
      await trackUsageEvent(message.event, message.params);
      const activationMilestone = resolveActivationMilestone(message.event);
      if (activationMilestone) {
        void trackActivationMilestoneIfNeeded(activationMilestone);
      }
      return createAnalyticsEventAck();
    }

    if (isGetTabContextMessage(message)) {
      return dependencies.getTabContext(toRuntimeMessageSender(sender));
    }

    if (isTabContextActiveMessage(message)) {
      return dependencies.isTabContextActive(toRuntimeMessageSender(message.ownerContext));
    }

    if (
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === CAPTURE_VISIBLE_TAB_SCREENSHOT_MESSAGE
    ) {
      return dependencies.captureVisibleTabScreenshot(toRuntimeMessageSender(sender));
    }

    const screenshotCacheResponse = await dependencies.handleVideoScreenshotCacheMessage(message);
    if (screenshotCacheResponse !== undefined) {
      return toMessagePayload(screenshotCacheResponse);
    }

    if (isRepositoryContentMessage(message, 'clip', 'markdown')) {
      return processRepositoryClipPayload(message.data, sender.tabId, dependencies.clipPipeline);
    }

    if (isRepositoryContentMessage(message, 'readingClip', 'content')) {
      return processRepositoryClipPayload(
        toReadingClipPayload(message.data),
        sender.tabId,
        dependencies.clipPipeline
      );
    }

    if (isRepositoryContentMessage(message, 'videoClip', 'content')) {
      return processRepositoryClipPayload(
        toVideoClipPayload(message.data),
        sender.tabId,
        dependencies.clipPipeline
      );
    }

    if (isTestConnectionMessage(message)) {
      return handleConnectionTest(message.rest)
        .then(toConnectionTestPayload)
        .catch((error) => {
          const msg = error instanceof Error ? error.message : String(error);
          return {
            success: false,
            error: msg,
            errorDescriptor: {
              key: 'connectionRestFailure',
              values: { reason: msg }
            },
            message: '',
            messageDescriptor: {
              key: 'connectionFailureWithReason',
              values: { reason: msg }
            }
          } satisfies MessagePayload;
        });
    }

    if (isTestVaultConnectionMessage(message)) {
      return handleVaultConnectionTest(message)
        .then(toConnectionTestPayload)
        .catch((error) => {
          const msg = error instanceof Error ? error.message : String(error);
          return {
            success: false,
            error: msg,
            errorDescriptor: {
              key: 'connectionRestFailure',
              values: { reason: msg }
            },
            message: '',
            messageDescriptor: {
              key: 'connectionFailureWithReason',
              values: { reason: msg }
            }
          } satisfies MessagePayload;
        });
    }

    if (isClipErrorMessage(message)) {
      const appError = isAppError(message.error)
        ? message.error
        : normalizeToAppError(message.error, {
            code: 'CONTENT_CLIP_FAILURE',
            domain: 'content',
            userMessageDescriptor: { key: 'clipFailed' }
          });
      const failure = createClipSaveFailure('failed', 'extraction', 'prepare');
      const messageKey = AI_CHAT_FAILURE_MESSAGES.get(appError.code);
      if (messageKey) {
        failure.code = appError.code;
        failure.message = { key: messageKey };
      }
      dispatchSupportPrompt(dependencies.clipPipeline, sender.tabId, {
        status: 'failure',
        failure,
        progress: { value: 100, variant: 'failure' }
      });
      await errorHandler.handle(appError, { suppressNotifications: true });
      await safeNotifyClipFailure(appError);
      return;
    }

    if (isClipResultMessage(message)) {
      const parsedPayload = parseClipPayloadForBoundary(message.payload);
      if (!parsedPayload) {
        void runBestEffortEffect(
          () => safeNotifyExtraction(INVALID_CLIP_PAYLOAD_ERROR),
          'clip.validation.notification'
        );
        return clipPayloadValidationFailure(message.payload);
      }
      return handleClipResult(
        { ...message, payload: parsedPayload },
        sender.tabId,
        dependencies.clipPipeline
      );
    }

    if (isOpenOptionsPageMessage(message)) {
      try {
        await dependencies.openOptionsPage(message.section);
        return { success: true };
      } catch (error) {
        console.error('Failed to open options page:', error);
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    return undefined;
  });
}
