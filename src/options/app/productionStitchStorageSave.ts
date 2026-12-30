import { resolveCanonicalVaultId } from '@shared/config/vaultRouterIdentity';
import type {
  RoutingRule as StoredRoutingRule,
  RoutingRuleType,
  VaultRouterConfig
} from '@shared/types/vault';
import type {
  ProductionStitchStorageControllerOptions,
  ProductionStitchStorageLoad
} from './productionStitchStorageTypes';

export function toStoredRuleType(type: string): RoutingRuleType {
  if (type === 'URL Pattern') {
    return 'url-pattern';
  }
  if (type === 'Keyword') {
    return 'keyword';
  }
  return 'domain';
}

export interface ProductionStitchStorageSave {
  syncRoutingRulesToDraft(): void;
  updateVaultField(index: number, field: string, value: unknown): void;
}

export function createProductionStitchStorageSave(
  options: ProductionStitchStorageControllerOptions,
  load: ProductionStitchStorageLoad
): ProductionStitchStorageSave {
  function resolveVaultIdByLabel(label: string, router: VaultRouterConfig): string {
    if (router.vaults.some((v) => v.id === label)) return label;
    const matched = router.vaults.find((vault) =>
      [vault.id, vault.name, vault.vault].filter(Boolean).includes(label)
    );
    return matched?.id ?? label;
  }

  function syncRoutingRulesToDraft(): void {
    const draft = options.getDraft();
    const router = load.ensureVaultRouter();
    const existingRules = router.rules ?? [];
    router.rules = options
      .getState()
      .routingRules.filter((rule) => !rule.pending)
      .map(
        (rule, index): StoredRoutingRule => ({
          id: existingRules[index]?.id ?? `rule-${index + 1}`,
          vaultId: resolveVaultIdByLabel(rule.target, router),
          type: toStoredRuleType(rule.type),
          pattern: rule.pattern,
          enabled: Boolean(rule.enabled),
          priority: Number(rule.priority) || 0
        })
      );
    router.vaults = router.vaults.map((vault) => ({ ...vault, rules: [] }));
    draft.vaultRouter = router;
  }

  function updateVaultField(index: number, field: string, value: unknown): void {
    const draft = options.getDraft();
    const router = load.ensureVaultRouter();
    const vault = router.vaults[index];
    if (!vault) {
      return;
    }
    switch (field) {
      case 'enabled':
        vault.enabled = Boolean(value);
        break;
      case 'name':
        vault.name = String(value ?? '');
        vault.vault = vault.name;
        break;
      case 'https':
        vault.httpsUrl = String(value ?? '');
        break;
      case 'http':
        vault.httpUrl = String(value ?? '');
        break;
      case 'key':
        vault.apiKey = String(value ?? '');
        break;
      default:
        return;
    }
    if (vault.id === resolveCanonicalVaultId(router)) {
      load.syncDefaultRestFromVault(vault);
    }
    draft.vaultRouter = router;
    options.scheduleDraftSave();
  }

  return {
    syncRoutingRulesToDraft,
    updateVaultField
  };
}

export function vaultConfigurationSnapshot(draft: import('@shared/types/options').CompleteOptions) {
  return JSON.stringify(
    draft.vaultRouter?.vaults.map((vault) => [
      vault.id,
      vault.name,
      vault.vault,
      vault.apiKey,
      vault.httpsUrl,
      vault.httpUrl,
      vault.localFolderId,
      vault.localFolderName,
      vault.enabled,
      vault.isDefault
    ])
  );
}
