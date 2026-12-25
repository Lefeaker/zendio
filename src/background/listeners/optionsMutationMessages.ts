import type { MessagePayload, MessageSenderInfo } from '../../platform/interfaces/messaging';
import { clearBackgroundAnalyticsData } from '../services/analyticsEvents';
import type { OptionsMutationCoordinator } from '../services/optionsMutationCoordinator';
import {
  applyStoredOptionsPatch,
  encodeStoredOptionsReplacement
} from '../../shared/config/storedOptionsCodec';
import { asOptionsMutationError } from '../../shared/config/deviceLocalVaultRecoveryTransaction';
import { snapshotPlainStructuredData } from '../../shared/config/losslessObjectBoundary';
import type {
  PlainStructuredObject,
  PlainStructuredValue
} from '../../shared/config/losslessObjectBoundaryTypes';
import {
  OPTIONS_MUTATION_MESSAGE_TYPE,
  OPTIONS_PATCH_RECEIPT,
  OPTIONS_REPLACE_RECEIPT,
  createOptionsMutationFailureResponse,
  createOptionsMutationSuccessResponse,
  type OptionsMutationRequest,
  type OptionsPatch
} from '../../shared/types/optionsMutationMessages';
import { toMessagePayload } from './runtimeMessageContracts';

type UntrustedValue = Parameters<typeof snapshotPlainStructuredData>[0];

function isObject(value: UntrustedValue): value is PlainStructuredObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: PlainStructuredObject, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

function isRequestId(value: PlainStructuredValue | undefined): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function isOptionsPatch(value: UntrustedValue): value is OptionsPatch {
  return applyStoredOptionsPatch({}, value).success;
}

function isOptionsMutationCommand(
  value: UntrustedValue
): value is OptionsMutationRequest['command'] {
  if (!isObject(value) || typeof value.kind !== 'string') return false;
  if (value.kind === 'patch') {
    return (
      hasExactKeys(
        value,
        value.expected === undefined ? ['kind', 'patches'] : ['kind', 'patches', 'expected']
      ) &&
      Array.isArray(value.patches) &&
      value.patches.length > 0 &&
      value.patches.length <= 100 &&
      value.patches.every(isOptionsPatch) &&
      (value.expected === undefined ||
        (Array.isArray(value.expected) &&
          value.expected.length > 0 &&
          value.expected.length <= 100 &&
          value.expected.every(isOptionsPatch)))
    );
  }
  if (value.kind === 'replace') {
    return (
      hasExactKeys(value, ['kind', 'replacement']) &&
      encodeStoredOptionsReplacement(value.replacement).success
    );
  }
  return (
    (value.kind === 'migrate' ||
      value.kind === 'clearAnalyticsData' ||
      value.kind === 'patchReceipt' ||
      value.kind === 'replaceReceipt') &&
    hasExactKeys(value, ['kind'])
  );
}

function isOptionsMutationRequest(value: UntrustedValue): value is OptionsMutationRequest {
  if (!isObject(value)) return false;
  return (
    hasExactKeys(value, ['type', 'requestId', 'command']) &&
    value.type === OPTIONS_MUTATION_MESSAGE_TYPE &&
    isRequestId(value.requestId) &&
    isOptionsMutationCommand(value.command)
  );
}

function responseRequestId(value: PlainStructuredObject): string {
  return typeof value.requestId === 'string' && value.requestId.length > 0
    ? value.requestId.slice(0, 128)
    : 'invalid-options-request';
}

// Receipts contain no option values. Eviction, duplicate IDs, worker restarts and
// platforms without a document identity all leave the write unconfirmed.
type Receipt = { kind: 'patch' | 'replace'; committed: boolean };
const receipts = new WeakMap<OptionsMutationCoordinator, Map<string, Receipt | null>>();
const recentMutationLimit = 128;
function mutationReceipt(
  coordinator: OptionsMutationCoordinator,
  sender: MessageSenderInfo,
  requestId: string,
  kind: Receipt['kind'] | 'patchReceipt' | 'replaceReceipt'
) {
  if (!sender.documentId) return;
  const key = JSON.stringify([
    sender.id,
    sender.documentId,
    sender.tabId,
    sender.frameId,
    requestId
  ]);
  const recent = receipts.get(coordinator) ?? new Map<string, Receipt | null>();
  if (kind === 'patchReceipt' || kind === 'replaceReceipt') {
    const saved = recent.get(key);
    return saved?.kind === (kind === 'patchReceipt' ? 'patch' : 'replace') ? saved : undefined;
  }
  const receipt = recent.has(key) ? null : { kind, committed: false };
  recent.set(key, receipt);
  if (recent.size > recentMutationLimit) {
    const oldest = recent.keys().next();
    if (!oldest.done) recent.delete(oldest.value);
  }
  receipts.set(coordinator, recent);
  return receipt;
}

export async function handleOptionsMutationMessage(
  coordinator: OptionsMutationCoordinator | undefined,
  message: UntrustedValue,
  sender: MessageSenderInfo = {}
): Promise<MessagePayload | undefined> {
  const snapshot = snapshotPlainStructuredData(message);
  if (!snapshot.ok || !isObject(snapshot.value)) return undefined;
  const candidate = snapshot.value;
  if (candidate.type !== OPTIONS_MUTATION_MESSAGE_TYPE) return undefined;
  const requestId = responseRequestId(candidate);
  if (!coordinator) {
    return toMessagePayload(
      createOptionsMutationFailureResponse(requestId, 'OPTIONS_MUTATION_AUTHORITY_UNAVAILABLE')
    );
  }
  if (!isOptionsMutationRequest(candidate)) {
    return toMessagePayload(
      createOptionsMutationFailureResponse(requestId, 'INVALID_OPTIONS_MUTATION')
    );
  }
  const { kind } = candidate.command;
  if (kind === 'patchReceipt' || kind === 'replaceReceipt') {
    return {
      type: kind === 'patchReceipt' ? OPTIONS_PATCH_RECEIPT : OPTIONS_REPLACE_RECEIPT,
      requestId,
      committed: mutationReceipt(coordinator, sender, requestId, kind)?.committed === true
    };
  }
  const receipt =
    kind === 'patch' || kind === 'replace'
      ? mutationReceipt(coordinator, sender, requestId, kind)
      : undefined;
  try {
    const result =
      candidate.command.kind === 'clearAnalyticsData'
        ? await coordinator.execute(
            {
              kind: 'patch',
              patches: [
                { path: ['privacyPreferences', 'analytics'], value: false },
                { path: ['privacyPreferences', 'errorReporting'], value: false },
                { path: ['privacyPreferences', 'debugMode'], value: false }
              ]
            },
            clearBackgroundAnalyticsData
          )
        : await coordinator.execute(candidate.command);
    if (receipt) receipt.committed = true;
    return toMessagePayload(createOptionsMutationSuccessResponse(requestId, result));
  } catch (error) {
    return toMessagePayload(
      createOptionsMutationFailureResponse(candidate.requestId, asOptionsMutationError(error).code)
    );
  }
}
