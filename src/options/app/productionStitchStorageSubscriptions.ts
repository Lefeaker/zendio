import type { Messages } from '@i18n';
import { resolveSchemaMessage } from '@options/stitch/schema/i18n';
import { createVaultFolderBinding } from './localVaultFolderActions';
import { hasRestWriteTarget, resolveVaultRestOptions } from '@shared/vaultConnection';
import type { VaultConfig } from '@shared/types/vault';
import type {
  ProductionStitchStorageControllerOptions,
  ProductionStitchStorageLoad
} from './productionStitchStorageTypes';
import {
  classifyPermissionPromptErrorOutcome,
  emitLocalVaultPermissionPrompted,
  emitLocalVaultPermissionResolved
} from '@options/services/connectionTester';

export interface ProductionStitchStorageSubscriptions {
  activateVaultLocalFolder(index: number): Promise<void>;
  chooseVaultLocalFolder(index: number): Promise<void>;
  clearVaultLocalFolder(index: number): Promise<void>;
}

export function createProductionStitchStorageSubscriptions(
  options: ProductionStitchStorageControllerOptions,
  load: ProductionStitchStorageLoad
): ProductionStitchStorageSubscriptions {
  let folderGeneration = 0;
  const binding = createVaultFolderBinding(options, load);
  function resolveCurrentMessages(): Messages | null {
    return options.getMessages?.() ?? null;
  }

  function getMessage(
    messages: Messages | null,
    key: keyof Messages,
    values: Record<string, string | number | boolean> = {}
  ): string {
    return resolveSchemaMessage(messages, key, values);
  }

  function permissionHelp(vault: VaultConfig) {
    const messages = resolveCurrentMessages();
    const current =
      options.getDraft().vaultRouter?.vaults.find((row) => row.id === vault.id) ?? vault;
    const unavailable = getMessage(messages, 'connectionLocalFolderUnavailable', {
      folderName: current.localFolderName || current.name
    });
    const next = hasRestWriteTarget(resolveVaultRestOptions(current))
      ? getMessage(messages, 'schemaStorageTestConnectionButton')
      : getMessage(messages, 'settingsVaultRest');
    return [unavailable, next].join(' ');
  }

  async function chooseVaultLocalFolder(index: number): Promise<void> {
    const row = load.ensureVaultRouter().vaults[index];
    if (!row || !options.isActive()) return;
    const vault = { ...row };
    const generation = ++folderGeneration;
    const isCurrent = () => options.isActive() && generation === folderGeneration;
    let picked = false;
    try {
      if (!options.fileSystemAccess) throw new Error('No directory picker');
      emitLocalVaultPermissionPrompted(options.getMessagingRepository(), 'options');
      const selection = await options.fileSystemAccess.chooseDirectory({
        suggestedName: vault.name || vault.vault
      });
      picked = true;
      await binding.commit(vault, selection, isCurrent);
      if (isCurrent())
        emitLocalVaultPermissionResolved(options.getMessagingRepository(), 'completed');
    } catch (error) {
      if (!isCurrent()) return;
      const messages = resolveCurrentMessages();
      emitLocalVaultPermissionResolved(
        options.getMessagingRepository(),
        classifyPermissionPromptErrorOutcome(error)
      );
      options.setConnectionNotice({
        title: getMessage(messages, 'schemaStorageLocalFolderAuthorizeWarningTitle'),
        body: picked ? getMessage(messages, 'saveFailed') : permissionHelp(vault),
        variant: 'warning'
      });
      options.refreshAppData();
      options.render('storage');
    }
  }

  async function clearVaultLocalFolder(index: number): Promise<void> {
    const row = load.ensureVaultRouter().vaults[index];
    if (!row?.localFolderId) return;
    const generation = ++folderGeneration;
    await binding.commit(
      { ...row },
      undefined,
      () => options.isActive() && generation === folderGeneration
    );
  }

  async function activateVaultLocalFolder(index: number): Promise<void> {
    const state = options.getState();
    const router = load.ensureVaultRouter();
    const vault = router.vaults[index];
    if (!vault) {
      return;
    }
    if (!vault.localFolderId) {
      await chooseVaultLocalFolder(index);
      return;
    }
    const generation = ++folderGeneration;
    const folderId = vault.localFolderId;
    const isCurrent = () => {
      const current = options.getDraft().vaultRouter?.vaults[index];
      return (
        options.isActive() &&
        generation === folderGeneration &&
        current?.id === vault.id &&
        current.localFolderId === folderId
      );
    };

    state.activeLocalFolderVaultIndex = state.activeLocalFolderVaultIndex === index ? null : index;
    options.render('storage');

    try {
      emitLocalVaultPermissionPrompted(options.getMessagingRepository(), 'options');
      const permission = await options.fileSystemAccess?.ensurePermission(vault.localFolderId);
      if (!isCurrent()) return;
      const messages = resolveCurrentMessages();
      emitLocalVaultPermissionResolved(
        options.getMessagingRepository(),
        permission === 'granted' ? 'completed' : 'failed'
      );
      if (permission !== 'granted') {
        options.setConnectionNotice({
          title: getMessage(messages, 'schemaStorageLocalFolderReauthorizeTitle'),
          body: permissionHelp(vault),
          variant: 'warning'
        });
        options.refreshAppData();
        options.render('storage');
        return;
      }
      options.setConnectionNotice({
        title: getMessage(messages, 'schemaStorageLocalFolderPermissionConfirmedTitle'),
        body: getMessage(messages, 'schemaStorageLocalFolderPermissionConfirmedBody', {
          vaultName: vault.localFolderName ?? vault.name ?? vault.vault
        }),
        variant: 'success'
      });
    } catch (error) {
      if (!isCurrent()) return;
      const messages = resolveCurrentMessages();
      emitLocalVaultPermissionResolved(
        options.getMessagingRepository(),
        classifyPermissionPromptErrorOutcome(error)
      );
      console.warn('[Options] Failed to refresh local vault folder permission:', error);
      options.setConnectionNotice({
        title: getMessage(messages, 'schemaStorageLocalFolderReauthorizeTitle'),
        body: permissionHelp(vault),
        variant: 'warning'
      });
      options.refreshAppData();
      options.render('storage');
      return;
    }

    options.refreshAppData();
    options.render('storage');
  }

  return {
    activateVaultLocalFolder,
    chooseVaultLocalFolder,
    clearVaultLocalFolder
  };
}
