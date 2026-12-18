import type { AppError } from '../../shared/errors';
import { isObjectRecord, isOptionalString } from '../../shared/guards';
import {
  isUserVisibleMessageDescriptor,
  type UserVisibleMessageDescriptor
} from '../../shared/i18n/userVisibleMessageDescriptor';

const SHOW_SUPPORT_PROMPT = 'SHOW_SUPPORT_PROMPT';

export type SupportPromptStatus = 'success' | 'failure' | 'warning' | 'progress';

export interface SupportPromptOptions {
  vaultName?: string;
  savedPath?: string;
  status?: SupportPromptStatus;
  error?: AppError;
  errorMessage?: string;
  progress?: {
    value: number;
    label?: string;
    message?: UserVisibleMessageDescriptor;
    variant?: 'progress' | 'success' | 'failure' | 'warning';
  };
}

export interface SupportPromptMessage {
  type: typeof SHOW_SUPPORT_PROMPT;
  vaultName?: string;
  savedPath?: string;
  status?: SupportPromptStatus;
  error?: unknown;
  errorMessage?: string;
  progress?: SupportPromptOptions['progress'];
}

function isSupportPromptStatus(value: unknown): value is SupportPromptStatus {
  return value === 'success' || value === 'failure' || value === 'warning' || value === 'progress';
}

export function isSupportPromptMessage(message: unknown): message is SupportPromptMessage {
  if (!isObjectRecord(message)) {
    return false;
  }

  const progress = isObjectRecord(message.progress) ? message.progress : undefined;

  return (
    message.type === SHOW_SUPPORT_PROMPT &&
    isOptionalString(message.vaultName) &&
    isOptionalString(message.savedPath) &&
    (message.status === undefined || isSupportPromptStatus(message.status)) &&
    isOptionalString(message.errorMessage) &&
    (message.progress === undefined ||
      (progress !== undefined &&
        typeof progress?.value === 'number' &&
        isOptionalString(progress.label) &&
        (progress.message === undefined || isUserVisibleMessageDescriptor(progress.message)) &&
        (progress.variant === undefined || isSupportPromptStatus(progress.variant))))
  );
}
