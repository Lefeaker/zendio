import type { RequestDeadlineOptions } from '../../shared/utils/requestDeadline';
import { runBestEffortEffect } from '../../shared/errors/bestEffortEffect';
import type { Options } from '../store';
import type { ClipPayload } from '../../shared/types';
import { classify } from '../llm/classifier';
import type { ClassifierResponse } from '../llm/classifier';
import { classifierErrors, errorHandler } from '../../shared/errors';
import { ClassificationResultSchema } from '../../shared/schemas';
import type { ClassificationResult as ClassificationResultT } from '../../shared/schemas';

// Re-export narrowed result type from schemas to keep public API stable
export type { ClassificationResult } from '../../shared/schemas';

const CLASSIFICATION_PREVIEW_LENGTH = 4000;

export function createClassificationPreview(payload: ClipPayload): string {
  return payload.markdown.slice(0, CLASSIFICATION_PREVIEW_LENGTH);
}

export async function classifyClip(
  options: Options,
  payload: ClipPayload,
  requestOptions: RequestDeadlineOptions = {},
  resultWillBeUsed = true
): Promise<ClassificationResultT> {
  const fallbackBase: ClassificationResultT = ClassificationResultSchema.parse({
    topics: [],
    tags: [],
    status: 'fallback' as const,
    ...(payload.type !== undefined && { type: payload.type }),
    ...(payload.meta?.platform !== undefined && { ai_platform: payload.meta.platform })
  });

  if (!options.classifier?.enabled || !resultWillBeUsed) {
    return { ...fallbackBase, fallbackReason: 'disabled' as const } as ClassificationResultT;
  }

  try {
    const preview = createClassificationPreview(payload);
    const response = await classify(
      options.classifier,
      {
        typeHint: payload.type || 'article',
        platform: payload.meta?.platform || 'unknown',
        url: payload.meta?.url || '',
        title: payload.title || 'Untitled'
      },
      preview,
      requestOptions
    );

    if (response.ok) {
      return normalizeClassificationPayload(response, fallbackBase);
    }

    const { error } = response;
    if (error.code === 'CLASSIFIER_TIMEOUT') {
      return ClassificationResultSchema.parse({ ...fallbackBase, fallbackReason: 'timeout' });
    }
    void runBestEffortEffect(
      () => errorHandler.handle(error, { suppressNotifications: true }),
      'classifier.failure'
    );
    return ClassificationResultSchema.parse({
      ...fallbackBase,
      fallbackReason: 'error' as const,
      errorDetail: error
    });
  } catch (error) {
    const errorDetail = classifierErrors.transportFailure(
      error instanceof Error ? error.message : String(error),
      {
        provider: options.classifier.provider,
        endpoint: options.classifier.endpoint
      },
      { cause: error }
    );
    void runBestEffortEffect(
      () => errorHandler.handle(errorDetail, { suppressNotifications: true }),
      'classifier.failure'
    );
    return ClassificationResultSchema.parse({
      ...fallbackBase,
      fallbackReason: 'error' as const,
      errorDetail
    });
  }
}

function normalizeClassificationPayload(
  response: Extract<ClassifierResponse, { ok: true }>,
  fallbackBase: ClassificationResultT
): ClassificationResultT {
  const payload = response.payload;
  const normalized: ClassificationResultT = {
    ...fallbackBase,
    status: 'success'
  };

  if (typeof payload.type === 'string') {
    normalized.type = payload.type;
  }

  if (typeof payload.ai_platform === 'string') {
    normalized.ai_platform = payload.ai_platform;
  }

  if (Array.isArray(payload.topics)) {
    normalized.topics = payload.topics.filter(isString);
  } else {
    normalized.topics = fallbackBase.topics ?? [];
  }

  if (Array.isArray(payload.tags)) {
    normalized.tags = payload.tags.filter(isString);
  } else {
    normalized.tags = fallbackBase.tags ?? [];
  }

  return ClassificationResultSchema.parse(normalized);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}
