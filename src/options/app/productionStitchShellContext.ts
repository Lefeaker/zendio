import type { Language, Messages } from '@i18n';
import type { CompleteOptions } from '@shared/types/options';
import { isAnalyticsDebugModeControlAvailable } from '@shared/analytics';
import {
  createSchemaTranslator,
  DEFAULT_PRODUCTION_ENGLISH_MESSAGES
} from '@options/stitch/schema/i18n';
import type { PreviewContent, PreviewStoreState, SchemaContext } from '@options/stitch/types';
import {
  createProductionContent,
  resolveExtensionVersionLabel
} from './productionStitchStateMapper';
import { localizeStitchContent } from './productionStitchLocalization';
import { resolveZendioOfficialWebsiteUrl } from '@shared/links/zendioOfficialWebsite';
import type {
  SectionInvalidationRequest,
  SectionInvalidationScope
} from '@ui/stitch-runtime/render/sectionInvalidation';

type ProductionStitchAppDataOptions = {
  connectionNotice?: PreviewContent['storage']['connectionNotice'];
  maintenanceLog: PreviewContent['maintenanceLog'];
};

function isPreviewContent(value: unknown): value is PreviewContent {
  return typeof value === 'object' && value !== null && 'brand' in value && 'nav' in value;
}

function isProductionStitchAppDataOptions(
  value: CompleteOptions | ProductionStitchAppDataOptions | undefined
): value is ProductionStitchAppDataOptions {
  return typeof value === 'object' && value !== null && 'maintenanceLog' in value;
}

function resolveDefaultPreviewContent(): PreviewContent {
  const globalAssets = (
    globalThis as typeof globalThis & {
      __AIIINOB_TEST_STITCH_ASSETS__?: { previewContent: PreviewContent };
    }
  ).__AIIINOB_TEST_STITCH_ASSETS__;

  if (globalAssets?.previewContent) {
    return globalAssets.previewContent;
  }

  throw new Error('[Options] Preview content is required to create production stitch app data.');
}

export function createProductionStitchAppData(
  previewContentOrDraft: PreviewContent | CompleteOptions,
  draftOrOptions: CompleteOptions | ProductionStitchAppDataOptions,
  maybeOptions?: ProductionStitchAppDataOptions
): PreviewContent {
  if (isPreviewContent(previewContentOrDraft)) {
    if (isProductionStitchAppDataOptions(draftOrOptions) || !maybeOptions) {
      throw new Error('[Options] Draft and app-data options are required.');
    }
    return createProductionContent(previewContentOrDraft, draftOrOptions, {
      ...(maybeOptions.connectionNotice ? { connectionNotice: maybeOptions.connectionNotice } : {}),
      maintenanceLog: maybeOptions.maintenanceLog
    });
  }

  if (!isProductionStitchAppDataOptions(draftOrOptions)) {
    throw new Error('[Options] App-data options are required.');
  }
  return createProductionContent(resolveDefaultPreviewContent(), previewContentOrDraft, {
    ...(draftOrOptions.connectionNotice
      ? { connectionNotice: draftOrOptions.connectionNotice }
      : {}),
    maintenanceLog: draftOrOptions.maintenanceLog
  });
}

export function createProductionStitchSchemaContext(options: {
  appData: PreviewContent;
  capabilities?: SchemaContext['capabilities'];
  previewContent?: PreviewContent;
  language: Language;
  messages: Messages | null;
  state: PreviewStoreState;
  browserTarget?: SchemaContext['browserTarget'];
}): SchemaContext {
  const effectiveMessages = options.messages ?? DEFAULT_PRODUCTION_ENGLISH_MESSAGES;
  const localizedAppData = localizeStitchContent(options.appData, {
    language: options.language,
    messages: effectiveMessages,
    previewContent: options.previewContent ?? options.appData
  });
  return {
    appData: {
      ...localizedAppData,
      brand: {
        ...localizedAppData.brand,
        title: 'Zendio',
        subtitle: resolveExtensionVersionLabel(),
        logo: '../icons/bannerlogo-128.png',
        websiteUrl: resolveZendioOfficialWebsiteUrl(options.language)
      }
    },
    capabilities: {
      analyticsDebugMode: isAnalyticsDebugModeControlAvailable(),
      ...options.capabilities
    },
    browserTarget: options.browserTarget ?? 'chrome',
    language: options.language,
    messages: effectiveMessages,
    state: options.state,
    t: createSchemaTranslator(effectiveMessages)
  };
}

export function validDomainRows(entries: Array<[string, string]>) {
  const keys = entries.map(([domain]) => domain.trim().toLowerCase());
  return !keys.includes('') && new Set(keys).size === keys.length;
}

export function syncProductionDomainEntries(
  draft: CompleteOptions,
  entries: Array<[string, string]>
): Array<[string, string]> {
  if (validDomainRows(entries))
    draft.domainMappings = Object.fromEntries(
      entries.map(([domain, alias]) => [domain.trim(), alias.trim()])
    );
  return entries.map(([domain, alias]) => [domain, alias]);
}

export function resolveProductionDomainEntries(
  domainMappingRows: Array<[string, string]>
): Array<[string, string]> {
  return domainMappingRows.length
    ? domainMappingRows.map(([domain, alias]) => [domain, alias])
    : [['', '']];
}

export function createProductionStitchMutator(options: {
  getState(): PreviewStoreState;
  render(scopes: SectionInvalidationRequest): void;
}) {
  return (
    mutator: (draftState: PreviewStoreState) => void,
    mutateOptions: { silent?: boolean; scope?: SectionInvalidationScope } = {}
  ) => {
    mutator(options.getState());
    if (!mutateOptions.silent) {
      if (!mutateOptions.scope) throw new Error('SECTION_INVALIDATION_SCOPE_REQUIRED');
      options.render(mutateOptions.scope);
    }
  };
}

const PERSISTENCE_TASK_INVALIDATION: Record<string, SectionInvalidationRequest> = {
  'maintenance:copy': 'maintenance',
  'maintenance:reviewRouting': 'maintenance',
  'options:import': 'maintenance',
  'options:language': 'locale-schema',
  'options:reload': 'maintenance',
  'options:repair': ['storage', 'output', 'maintenance'],
  'options:theme': 'theme',
  'privacy:clear': 'overview-usage',
  'usage:reset': 'overview-usage'
};

export function resolveProductionStitchTaskInvalidation(key: string): SectionInvalidationRequest {
  const scopes = key.startsWith('privacy:') ? 'overview-usage' : PERSISTENCE_TASK_INVALIDATION[key];
  if (!scopes) throw new Error(`UNKNOWN_OPTIONS_PERSISTENCE_TASK:${key}`);
  return scopes;
}

export function resolveProductionStitchTaskOwner(key: string): string {
  if (key.startsWith('privacy:')) return 'privacy';
  return [
    'maintenance:copy',
    'maintenance:reviewRouting',
    'options:import',
    'options:repair',
    'options:reload'
  ].includes(key)
    ? 'maintenance'
    : key;
}
