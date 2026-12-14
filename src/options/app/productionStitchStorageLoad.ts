import { resolveCanonicalVaultId } from '@shared/config/vaultRouterIdentity';
import type { CompleteOptions } from '@shared/types/options';
import type { VaultConfig, VaultRouterConfig } from '@shared/types/vault';
import { restEndpointsForVault } from '@shared/vaultConnection';
import type {
  ProductionStitchStorageControllerOptions,
  ProductionStitchStorageLoad
} from './productionStitchStorageTypes';

export function createProductionStitchStorageLoad(
  options: ProductionStitchStorageControllerOptions
): ProductionStitchStorageLoad {
  function ensureVaultRouter(): VaultRouterConfig {
    const draft = options.getDraft();
    if (!draft.vaultRouter?.vaults?.length) {
      draft.vaultRouter = routerFromRest(draft);
    }
    return draft.vaultRouter;
  }

  function syncDefaultRestFromVault(vault: VaultConfig): void {
    const draft = options.getDraft();
    draft.rest.vault = vault.name || vault.vault;
    draft.rest.baseUrl = vault.httpsUrl || vault.httpUrl || draft.rest.baseUrl;
    draft.rest.httpsUrl = vault.httpsUrl;
    draft.rest.httpUrl = vault.httpUrl;
    draft.rest.apiKey = vault.apiKey;
    draft.rest.localFolderId = vault.localFolderId;
    draft.rest.localFolderName = vault.localFolderName;
  }

  function syncDefaultVaultFromRest(): void {
    const draft = options.getDraft();
    const router = ensureVaultRouter();
    const id = resolveCanonicalVaultId(router);
    const defaultVault = router.vaults.find((vault) => vault.id === id);
    if (!defaultVault) {
      return;
    }
    defaultVault.name = draft.rest.vault;
    defaultVault.vault = draft.rest.vault;
    Object.assign(defaultVault, restEndpointsForVault(draft.rest));
    defaultVault.apiKey = draft.rest.apiKey;
    defaultVault.localFolderId = draft.rest.localFolderId;
    defaultVault.localFolderName = draft.rest.localFolderName;
    defaultVault.enabled = true;
    defaultVault.isDefault = true;
  }

  return {
    ensureVaultRouter,
    syncDefaultRestFromVault,
    syncDefaultVaultFromRest
  };
}

export function routerFromRest(draft: CompleteOptions): VaultRouterConfig {
  return {
    defaultVaultId: 'default',
    vaults: [
      {
        id: 'default',
        name: draft.rest.vault,
        vault: draft.rest.vault,
        ...(draft.rest.localFolderId ? { localFolderId: draft.rest.localFolderId } : {}),
        ...(draft.rest.localFolderName ? { localFolderName: draft.rest.localFolderName } : {}),
        ...restEndpointsForVault(draft.rest),
        apiKey: draft.rest.apiKey,
        enabled: true,
        isDefault: true
      }
    ],
    rules: []
  };
}
