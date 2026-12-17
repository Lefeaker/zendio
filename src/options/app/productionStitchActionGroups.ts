import { vaultConfigurationSnapshot } from './productionStitchStorageSave';
import { RestOptionsSchema } from '@shared/schemas/options.schema';
import type { ActionRegistry } from '@options/schema-runtime/actionRuntime';
import type { PreviewContent, PreviewStoreState } from '@options/stitch/types';
import type { Messages } from '@i18n';
import { resolveSchemaMessage } from '@options/stitch/schema/i18n';
import type { ConnectionTestResult } from '@shared/types/connection';
import type { CompleteOptions } from '@shared/types/options';
import type { VaultRouterConfig } from '@shared/types/vault';
import { allocateVaultId } from '@shared/config/vaultRouterIdentity';
import { toRoutingRules } from './productionStitchStateMapper';
import type { SectionInvalidationScope } from '@ui/stitch-runtime/render/sectionInvalidation';

type ProductionStitchActions = ActionRegistry<PreviewStoreState, PreviewContent>;
interface ProductionStitchActionGroupContext {
  getAppData(): PreviewContent;
  getDraft(): CompleteOptions;
  getMessages(): Messages | null;
  getState(): PreviewStoreState;
  isActive(): boolean;
  setConnectionNotice(notice: PreviewContent['storage']['connectionNotice']): void;
  activateVaultLocalFolder(index: number): Promise<void>;
  applyConnectionNotice(result: ConnectionTestResult): void;
  chooseVaultLocalFolder(index: number): Promise<void>;
  clearVaultLocalFolder(index: number): Promise<void>;
  currentDomainEntries(): Array<[string, string]>;
  ensureVaultRouter(): VaultRouterConfig;
  refreshAppData(): void;
  render(scope: SectionInvalidationScope): void;
  runPersistenceTask(key: string, task: () => Promise<void>): void;
  runVaultListConnectionTest(): Promise<ConnectionTestResult>;
  scheduleDraftSave(): void;
  syncDomainEntries(entries: Array<[string, string]>): void;
  syncRoutingRulesToDraft(): void;
  updateVaultField(index: number, field: string, value: unknown): void;
}

export function createProductionRoutingActions(
  context: ProductionStitchActionGroupContext
): ProductionStitchActions {
  return {
    'routing:add': () => {
      const state = context.getState();
      state.routingRules = [
        ...state.routingRules,
        {
          type: 'Domain',
          pattern: '',
          target: context.ensureVaultRouter().defaultVaultId ?? context.getDraft().rest.vault,
          priority: 50,
          enabled: true
        }
      ];
      context.syncRoutingRulesToDraft();
      context.scheduleDraftSave();
      context.render('storage');
    },
    'routing:remove': ({ args }) => {
      const index = Number(args[0] ?? -1);
      const state = context.getState();
      state.routingRules = state.routingRules.filter((_, ruleIndex) => ruleIndex !== index);
      context.syncRoutingRulesToDraft();
      context.scheduleDraftSave();
      context.render('storage');
    },
    'routing:updateField': ({ args, value }) => {
      const state = context.getState();
      const rule = state.routingRules[Number(args[0] ?? -1)];
      const field = String(args[1] ?? '');
      if (rule && field) {
        (rule as unknown as Record<string, unknown>)[field] = value;
        context.syncRoutingRulesToDraft();
        context.scheduleDraftSave();
      }
    },
    'routing:updatePriority': ({ args, value }) => {
      const rule = context.getState().routingRules[Number(args[0] ?? -1)];
      if (rule) {
        rule.priority = typeof value === 'number' || value === '' ? value : Number(value);
        context.syncRoutingRulesToDraft();
        context.scheduleDraftSave();
      }
    }
  };
}

export function createProductionStorageActions(
  context: ProductionStitchActionGroupContext
): ProductionStitchActions {
  let connectionGeneration = 0;
  return {
    'storage:addVault': () => {
      connectionGeneration += 1;
      const draft = context.getDraft();
      const router = context.ensureVaultRouter();
      const nextIndex = router.vaults.length + 1;
      router.vaults.push({
        id: allocateVaultId(router.vaults.map(({ id }) => id)),
        name: `Vault ${nextIndex}`,
        vault: `Vault ${nextIndex}`,
        httpsUrl: draft.rest.httpsUrl ?? draft.rest.baseUrl,
        httpUrl: draft.rest.httpUrl ?? draft.rest.baseUrl,
        apiKey: '',
        enabled: true
      });
      draft.vaultRouter = router;
      context.scheduleDraftSave();
      context.render('storage');
    },
    'storage:removeVault': ({ args }) => {
      connectionGeneration += 1;
      const index = Number(args[0] ?? -1);
      const draft = context.getDraft();
      const router = context.ensureVaultRouter();
      const vault = router.vaults[index];
      if (!vault || vault.isDefault || vault.id === router.defaultVaultId || index === 0) {
        return;
      }
      router.vaults.splice(index, 1);
      router.rules = (router.rules ?? []).filter((rule) => rule.vaultId !== vault.id);
      draft.vaultRouter = router;
      context.getState().routingRules = toRoutingRules(draft);
      context.scheduleDraftSave();
      context.render('storage');
    },
    'storage:updateVaultField': ({ args, value }) => {
      connectionGeneration += 1;
      context.updateVaultField(Number(args[0] ?? -1), String(args[1] ?? ''), value);
    },
    'storage:activateLocalFolder': ({ args }) => {
      connectionGeneration += 1;
      void context.activateVaultLocalFolder(Number(args[0] ?? -1));
    },
    'storage:chooseLocalFolder': ({ args }) => {
      connectionGeneration += 1;
      void context.chooseVaultLocalFolder(Number(args[0] ?? -1));
    },
    'storage:deleteLocalFolder': ({ args }) => {
      connectionGeneration += 1;
      const index = Number(args[0] ?? -1);
      context.runPersistenceTask('storage:deleteLocalFolder', () =>
        context.clearVaultLocalFolder(index)
      );
    },
    'storage:cancelLocalFolderDelete': () => {
      context.getState().activeLocalFolderVaultIndex = null;
      context.render('storage');
    },
    'storage:testConnection': () => {
      context.ensureVaultRouter();
      const generation = ++connectionGeneration;
      if (!RestOptionsSchema.shape.apiKey.safeParse(context.getDraft().rest.apiKey).success) {
        context.setConnectionNotice({
          title: resolveSchemaMessage(context.getMessages(), 'schemaStorageConnectionNoticeTitle'),
          body:
            resolveSchemaMessage(context.getMessages(), 'schemaStorageVaultApiKeyColumnLabel') +
            ' ≥ 10',
          variant: 'danger'
        });
        context.refreshAppData();
        context.render('storage');
        return;
      }
      const snapshot = () => vaultConfigurationSnapshot(context.getDraft());
      const testedConfiguration = snapshot();
      const isCurrent = () =>
        context.isActive() &&
        generation === connectionGeneration &&
        snapshot() === testedConfiguration;
      void (async () => {
        try {
          const result = await context.runVaultListConnectionTest();
          if (!isCurrent()) return;
          context.applyConnectionNotice(result);
        } catch (error) {
          if (!isCurrent()) return;
          context.setConnectionNotice({
            title: resolveSchemaMessage(
              context.getMessages(),
              'schemaStorageConnectionNoticeTitle'
            ),
            body: error instanceof Error ? error.message : String(error),
            variant: 'danger'
          });
          context.refreshAppData();
        }
        if (isCurrent()) context.render('storage');
      })();
    }
  };
}

export function createProductionDomainActions(
  context: ProductionStitchActionGroupContext
): ProductionStitchActions {
  return {
    'domain:add': () => {
      const entries = context
        .currentDomainEntries()
        .filter(([domain, alias]) => domain.trim() || alias.trim());
      entries.push([`example-${entries.length + 1}.com`, 'folder']);
      context.syncDomainEntries(entries);
      context.scheduleDraftSave();
      context.render('output');
    },
    'domain:update': ({ args, value }) => {
      const index = Number(args[0] ?? -1);
      const field = String(args[1] ?? '');
      const entries = context.currentDomainEntries();
      const entry = entries[index];
      if (!entry) {
        return;
      }
      if (field === 'domain') {
        entry[0] = String(value ?? '');
      } else if (field === 'alias') {
        entry[1] = String(value ?? '');
      }
      context.syncDomainEntries(entries);
      context.scheduleDraftSave();
    },
    'domain:remove': ({ args }) => {
      const index = Number(args[0] ?? -1);
      const entries = context
        .currentDomainEntries()
        .filter((_, entryIndex) => entryIndex !== index);
      context.syncDomainEntries(entries);
      context.scheduleDraftSave();
      context.render('output');
    }
  };
}

export function updateExperimentalBoolean(
  draft: CompleteOptions,
  state: PreviewStoreState,
  field: 'pageSummaryEnabled' | 'readingOverlaySummaryEnabled' | 'subtitleTranslationEnabled'
): void {
  if (field === 'pageSummaryEnabled') {
    draft.pageSummary.enabled = false;
  }
  if (field === 'readingOverlaySummaryEnabled') {
    draft.readingOverlaySummary.enabled = false;
  }
  if (field === 'subtitleTranslationEnabled') {
    draft.subtitleTranslation.enabled = false;
  }
  state[field] = false;
}
