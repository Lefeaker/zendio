import type { Language, Messages } from '@i18n';
import type { CompleteOptions, StoredOptions } from '@shared/types/options';
import type { PreviewContent, PreviewStoreState, SchemaContext } from '@options/stitch/types';
import {
  applyOptionsToState,
  createInitialStitchState,
  persistTheme,
  resolveStoredTheme,
  resolveThemePreference
} from './productionStitchStateMapper';
import {
  validDomainRows,
  createProductionStitchAppData,
  createProductionStitchSchemaContext
} from './productionStitchShellContext';
import { createInitialDraft, resolveDefaultDomainMappingRows } from './productionStitchShellState';
import {
  createProductionStitchMaintenanceState,
  type ProductionMaintenanceActionNotice,
  type ProductionMaintenanceRunDiagnosisOptions
} from './productionStitchMaintenanceState';

interface ProductionStitchShellMutableStateOptions {
  previewContent: PreviewContent;
  initialOptions?: StoredOptions | CompleteOptions | null;
  language: Language;
  messages: Messages | null;
  localFolderSupported?: boolean;
  browserTarget?: SchemaContext['browserTarget'];
}

export interface ProductionStitchShellMutableState {
  createSchemaContext(this: void): SchemaContext;
  getAppData(this: void): PreviewContent;
  setAppData(this: void, appData: PreviewContent): void;
  refreshAppData(this: void): void;
  getConnectionNotice(this: void): PreviewContent['storage']['connectionNotice'] | undefined;
  setConnectionNotice(
    this: void,
    notice: PreviewContent['storage']['connectionNotice'] | undefined
  ): void;
  getCurrentLanguage(this: void): Language;
  getCurrentMessages(this: void): Messages | null;
  setLanguageResource(
    this: void,
    resource: { messages: Messages | null; language: Language }
  ): void;
  getDomainMappingRows(this: void): Array<[string, string]>;
  setDomainMappingRows(this: void, entries: Array<[string, string]>): void;
  getDraft(this: void): CompleteOptions;
  setDraft(this: void, draft: CompleteOptions): void;
  disposeMaintenance(this: void): void;
  runMaintenanceDiagnosis(this: void, options: ProductionMaintenanceRunDiagnosisOptions): void;
  setMaintenanceActionNotice(this: void, notice: ProductionMaintenanceActionNotice): void;
  waitForMaintenanceIdle(this: void): Promise<void>;
  getState(this: void): PreviewStoreState;
  setState(this: void, state: PreviewStoreState): void;
  resetOptions(this: void, options?: StoredOptions | CompleteOptions | null): void;
}

export function createProductionStitchShellMutableState({
  previewContent,
  initialOptions = null,
  language,
  messages,
  browserTarget = 'chrome',
  localFolderSupported = browserTarget !== 'firefox'
}: ProductionStitchShellMutableStateOptions): ProductionStitchShellMutableState {
  let draft = createInitialDraft(initialOptions);
  let currentLanguage = language;
  let currentMessages = messages;
  let connectionNotice: PreviewContent['storage']['connectionNotice'] | undefined;
  const maintenance = createProductionStitchMaintenanceState();
  let domainMappingRows: Array<[string, string]> = resolveDefaultDomainMappingRows(draft);
  let appData = createProductionStitchAppData(previewContent, draft, {
    maintenanceLog: maintenance.getLegacyLog()
  });
  let state = applyOptionsToState(createInitialStitchState(appData), draft, appData);
  state.interfaceThemePreference = resolveThemePreference(draft);
  state.previewTheme = resolveStoredTheme(draft);
  state.previewLanguage = currentLanguage;
  state.previewTheme = persistTheme(state.interfaceThemePreference);

  function createSchemaContext(): SchemaContext {
    const context = createProductionStitchSchemaContext({
      appData,
      previewContent,
      language: currentLanguage,
      messages: currentMessages,
      state,
      capabilities: { localFolderSupported },
      browserTarget
    });
    if (!validDomainRows(domainMappingRows)) {
      context.appData.output.domainMappings = domainMappingRows.map(([domain, alias]) => [
        domain,
        alias,
        ''
      ]);
    }
    maintenance.bind(context.appData);
    return context;
  }

  function refreshAppData(): void {
    appData = createProductionStitchAppData(previewContent, draft, {
      ...(connectionNotice ? { connectionNotice } : {}),
      maintenanceLog: maintenance.getLegacyLog()
    });
    state.maintenanceLog = maintenance.getLegacyLog();
  }

  return {
    createSchemaContext,
    getAppData: () => appData,
    setAppData: (nextAppData) => {
      appData = nextAppData;
    },
    refreshAppData,
    getConnectionNotice: () => connectionNotice,
    setConnectionNotice: (notice) => {
      connectionNotice = notice;
    },
    getCurrentLanguage: () => currentLanguage,
    getCurrentMessages: () => currentMessages,
    setLanguageResource: (resource) => {
      currentMessages = resource.messages;
      currentLanguage = resource.language;
      state.previewLanguage = resource.language;
    },
    getDomainMappingRows: () => domainMappingRows,
    setDomainMappingRows: (entries) => {
      domainMappingRows = entries;
    },
    getDraft: () => draft,
    setDraft: (nextDraft) => {
      draft = nextDraft;
    },
    disposeMaintenance: maintenance.dispose,
    runMaintenanceDiagnosis: maintenance.runDiagnosis,
    setMaintenanceActionNotice: maintenance.setActionNotice,
    waitForMaintenanceIdle: maintenance.waitForIdle,
    getState: () => state,
    setState: (nextState) => {
      state = nextState;
    },
    resetOptions: (options = null) => {
      const index = state.activeLocalFolderVaultIndex;
      const prior = index == null ? undefined : draft.vaultRouter?.vaults[index];
      const previous = draft.domainMappings;
      draft = createInitialDraft(options);
      const current = index == null ? undefined : draft.vaultRouter?.vaults[index];
      if (!prior || prior.id !== current?.id || prior.localFolderId !== current.localFolderId) {
        state.activeLocalFolderVaultIndex = null;
      }
      // Sync storage may sort object keys without invalidating the mounted table.
      // Keep both its row-index bindings and subsequent renders in the same order.
      const incoming = new Map(resolveDefaultDomainMappingRows(draft));
      const ordered: Array<[string, string]> = [];
      for (const [key] of domainMappingRows) {
        const value = incoming.get(key);
        if (value !== undefined) {
          ordered.push([key, value]);
          incoming.delete(key);
        }
      }
      const reordered = [...ordered, ...incoming];
      const unchanged =
        Object.keys(previous).length === reordered.length &&
        reordered.every(([key, value]) => previous[key] === value);
      if (validDomainRows(domainMappingRows) || !unchanged) domainMappingRows = reordered;
      draft.domainMappings = Object.fromEntries(reordered);
      refreshAppData();
      state = applyOptionsToState(state, draft, appData);
      state.interfaceThemePreference = resolveThemePreference(draft);
      state.previewTheme = resolveStoredTheme(draft);
      state.previewTheme = persistTheme(state.interfaceThemePreference);
    }
  };
}
