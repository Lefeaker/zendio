import { z } from 'zod';
import type { MessagePayload } from '../../platform/interfaces/messaging';
import { isObjectRecord } from '../../shared/guards/object';
import { OPTIONS_MUTATION_MESSAGE_TYPE } from '../../shared/types/optionsMutationMessages';
import { USAGE_STATS_MESSAGE_TYPE } from '../../shared/types/usageStatsMessages';

type UntrustedValue = unknown;

const OpenOptionsPageMessageSchema = z.object({
  type: z.literal('openOptionsPage'),
  section: z.string().optional()
});

const GetTabContextMessageSchema = z.object({
  type: z.literal('AIIOB_GET_TAB_CONTEXT')
});

const RuntimeOwnerContextSchema = z
  .object({
    tabId: z.number().int().nonnegative().optional(),
    windowId: z.number().int().nonnegative().optional(),
    frameId: z.number().int().nonnegative().optional()
  })
  .refine(
    (value) =>
      value.tabId !== undefined || value.windowId !== undefined || value.frameId !== undefined
  );

const IsTabContextActiveMessageSchema = z.object({
  type: z.literal('AIIOB_IS_TAB_CONTEXT_ACTIVE'),
  ownerContext: RuntimeOwnerContextSchema
});

type OpenOptionsPageMessage = z.infer<typeof OpenOptionsPageMessageSchema>;
type GetTabContextMessage = z.infer<typeof GetTabContextMessageSchema>;
type IsTabContextActiveMessage = z.infer<typeof IsTabContextActiveMessageSchema>;

export type RuntimeMessageSender = {
  tabId?: number;
  frameId?: number;
  windowId?: number;
};

type RuntimeMessageSenderInput = {
  tabId?: number | undefined;
  frameId?: number | undefined;
  windowId?: number | undefined;
};

export type RuntimeTabContextPayload = Record<string, MessagePayload>;

export function isRepositoryContentMessage(
  message: UntrustedValue,
  type: 'clip' | 'readingClip' | 'videoClip',
  contentField: 'markdown' | 'content'
): message is { data: Record<string, UntrustedValue>; type: string } {
  return (
    isObjectRecord(message) &&
    message.type === type &&
    isObjectRecord(message.data) &&
    typeof message.data[contentField] === 'string'
  );
}

export function toMessagePayload(value: UntrustedValue): MessagePayload {
  return value as MessagePayload;
}

export function resolveActivationMilestone(
  eventName: string
): 'onboarding_completed' | 'first_reader_exported' | 'first_video_exported' | null {
  if (eventName === 'onboarding_completed') return 'onboarding_completed';
  if (eventName === 'reader_exported') return 'first_reader_exported';
  if (eventName === 'video_exported') return 'first_video_exported';
  return null;
}

export function toRuntimeMessageSender(value: RuntimeMessageSenderInput): RuntimeMessageSender {
  return {
    ...(typeof value.tabId === 'number' ? { tabId: value.tabId } : {}),
    ...(typeof value.frameId === 'number' ? { frameId: value.frameId } : {}),
    ...(typeof value.windowId === 'number' ? { windowId: value.windowId } : {})
  };
}

export function isOpenOptionsPageMessage(
  message: UntrustedValue
): message is OpenOptionsPageMessage {
  return OpenOptionsPageMessageSchema.safeParse(message).success;
}

export function isGetTabContextMessage(message: UntrustedValue): message is GetTabContextMessage {
  return GetTabContextMessageSchema.safeParse(message).success;
}

export function isTabContextActiveMessage(
  message: UntrustedValue
): message is IsTabContextActiveMessage {
  return IsTabContextActiveMessageSchema.safeParse(message).success;
}

export function isOptionsMutationMessageCandidate(message: UntrustedValue): boolean {
  return isObjectRecord(message) && message.type === OPTIONS_MUTATION_MESSAGE_TYPE;
}

export function isUsageStatsMessageCandidate(message: UntrustedValue): boolean {
  return isObjectRecord(message) && message.type === USAGE_STATS_MESSAGE_TYPE;
}
