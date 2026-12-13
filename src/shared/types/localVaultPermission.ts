import { isNonEmptyString, isObjectRecord, isOptionalString } from '../guards';

export const SHOW_LOCAL_VAULT_PERMISSION_PROMPT = 'SHOW_LOCAL_VAULT_PERMISSION_PROMPT';

export interface LocalVaultPermissionPromptRequest {
  deadlineAt?: number;
  allowsRest?: boolean;
  folderId: string;
  folderName?: string;
  vaultName?: string;
}

export interface LocalVaultPermissionPromptMessage extends LocalVaultPermissionPromptRequest {
  type: typeof SHOW_LOCAL_VAULT_PERMISSION_PROMPT;
}

export interface LocalVaultPermissionPromptResponse {
  action: 'granted' | 'use-rest' | 'cancelled' | 'failed';
  permissionState?: 'granted' | 'prompt' | 'denied' | 'missing' | 'unsupported';
  persistRest?: boolean;
  errorMessage?: string;
}

export function isLocalVaultPermissionPromptMessage(
  message: unknown
): message is LocalVaultPermissionPromptMessage {
  if (!isObjectRecord(message)) {
    return false;
  }

  if (message.type !== SHOW_LOCAL_VAULT_PERMISSION_PROMPT) {
    return false;
  }
  if (!isNonEmptyString(message.folderId)) {
    return false;
  }
  if (!isOptionalString(message.folderName)) {
    return false;
  }
  if (!isOptionalString(message.vaultName)) {
    return false;
  }
  if (message.allowsRest !== undefined && typeof message.allowsRest !== 'boolean') {
    return false;
  }
  return (
    message.deadlineAt === undefined ||
    (typeof message.deadlineAt === 'number' && Number.isSafeInteger(message.deadlineAt))
  );
}

export function isLocalVaultPermissionPromptResponse(
  value: unknown
): value is LocalVaultPermissionPromptResponse {
  if (!isObjectRecord(value)) return false;
  return (
    (value.action === 'granted' ||
      value.action === 'use-rest' ||
      value.action === 'cancelled' ||
      value.action === 'failed') &&
    (value.permissionState === undefined ||
      value.permissionState === 'granted' ||
      value.permissionState === 'prompt' ||
      value.permissionState === 'denied' ||
      value.permissionState === 'missing' ||
      value.permissionState === 'unsupported') &&
    (value.persistRest === undefined || typeof value.persistRest === 'boolean') &&
    isOptionalString(value.errorMessage)
  );
}
