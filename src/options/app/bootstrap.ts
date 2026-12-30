import { showRoutingRecovery } from './routingRecovery';
import type { FileSystemAccessService } from '@platform/interfaces/fileSystemAccess';
import { applyElementLanguage } from '@i18n/elementLanguage';
import {
  configureI18nStorage,
  createDefaultPageI18nController,
  type Language,
  type PageI18nController
} from '@i18n';
import { configureAnalyticsConfigManager } from '../../shared/errors/analytics/analyticsConfig';
import { configureGlobalStateManagerStorage } from '../../shared/state/globalStateManager';
import { DI_TOKENS } from '../../shared/di/tokens';
import { resolveRepository } from '../../shared/di/serviceRegistry';
import type { IOptionsRepository, IMessagingRepository } from '../../shared/repositories';
import type { RuntimeService } from '../../platform/interfaces/runtime';
import type { StorageService } from '../../platform/interfaces/storage';
import { IncompleteRoutingError } from '@shared/config/routingStorage';
import { showStatusMessage } from '../components/messages';
import { createOptionsFormAdapter } from '../components/optionsFormAdapter';
import { chromeOptionsPersistence } from '../services/persistence';
import { consumeYamlMigrationNotice } from '../state/optionsStore';
import { createOptionsController, type OptionsController } from './optionsController';
import { registerOptionsController } from './optionsControllerContext';
import { createOptionsAutoSaveNotificationCallbacks } from './optionsAutoSaveNotifications';
export { showAutoSaveNotice } from './optionsAutoSaveNotifications';
import { getOptionsMessages, setOptionsI18nContext } from './i18nContext';
import {
  mountProductionStitchShell,
  type MountedProductionStitchShell
} from './productionStitchShell';
import { trackInitialOptionsTelemetry } from './productionStitchTelemetry';
import type { UsageStatsClientLike } from './usage-dashboard/usageStatsClient';
import { bindProductionStitchAuthoritativeRebase } from './productionStitchAuthoritativeRebase';

export interface OptionsAppBootstrapDependencies {
  storage: StorageService;
  runtime?: Pick<RuntimeService, 'getURL' | 'getBrowserTarget'>;
  fileSystemAccess?: FileSystemAccessService | undefined;
  usageStatsClient?: UsageStatsClientLike;
}

type CleanupFn = () => void | Promise<void>;
const cleanupHandlers: CleanupFn[] = [];
let optionsAppBootstrapStorage: StorageService | null = null;
let declarativeI18nController: PageI18nController | null = null;
let unloadCleanupRegistered = false;
let optionsController: OptionsController | null = null;
let mountedShell: MountedProductionStitchShell | null = null;

export function configureOptionsAppBootstrapStorage(storage: StorageService): void {
  optionsAppBootstrapStorage = storage;
}

function resolveOptionsAppBootstrapDependencies(
  dependencies?: Partial<OptionsAppBootstrapDependencies>
): OptionsAppBootstrapDependencies {
  if (dependencies?.storage) {
    optionsAppBootstrapStorage = dependencies.storage;
    return {
      storage: dependencies.storage,
      ...(dependencies.runtime ? { runtime: dependencies.runtime } : {}),
      ...(dependencies.usageStatsClient ? { usageStatsClient: dependencies.usageStatsClient } : {})
    };
  }

  if (!optionsAppBootstrapStorage) {
    throw new Error('[Options] StorageService is required for bootstrap.');
  }

  return {
    storage: optionsAppBootstrapStorage
  };
}

async function ensureDeclarativeI18nController(): Promise<PageI18nController> {
  if (!declarativeI18nController) {
    const controller = createDefaultPageI18nController();
    await controller.load();
    if (typeof document !== 'undefined') {
      controller.mount(document);
    }
    declarativeI18nController = controller;
  }

  return declarativeI18nController;
}

function applyOptionsI18n(controller: PageI18nController) {
  const resource = controller.getCurrentResource();
  const root = globalThis.document?.documentElement;
  if (resource && root) applyElementLanguage(root, resource.language);
  setOptionsI18nContext(controller.getBinder(), resource);
  return resource;
}

async function initializeOptionsController(): Promise<OptionsController> {
  if (optionsController) {
    await optionsController.dispose();
    optionsController = null;
  }

  const controller = createOptionsController({
    persistence: chromeOptionsPersistence,
    formAdapter: createOptionsFormAdapter(),
    autoSaveDebounceMs: 400,
    ...createOptionsAutoSaveNotificationCallbacks(() => optionsController)
  });

  optionsController = controller;
  registerOptionsController(controller);
  registerCleanup(async () => {
    await controller.dispose();
    if (optionsController === controller) {
      optionsController = null;
    }
  });
  return controller;
}

export async function bootstrapOptionsApp(
  dependencies?: Partial<OptionsAppBootstrapDependencies>
): Promise<void> {
  await disposeCleanupHandlers();
  teardownMountedShell();
  ensureUnloadCleanup();

  const { storage, runtime, usageStatsClient } =
    resolveOptionsAppBootstrapDependencies(dependencies);
  configureAnalyticsConfigManager(storage);
  configureGlobalStateManagerStorage(storage);
  configureI18nStorage(storage.sync);

  const i18nController = await ensureDeclarativeI18nController();
  const resource = applyOptionsI18n(i18nController);
  const controller = await initializeOptionsController();
  const repository = resolveRepository<IOptionsRepository>(DI_TOKENS.IOptionsRepository);
  const stored = await controller.loadInitialState().catch(async (error: unknown) => {
    if (!(error instanceof IncompleteRoutingError)) throw error;
    registerCleanup(showRoutingRecovery(await getOptionsMessages(), repository, error.snapshotId));
    return null;
  });
  if (!stored) return;
  const { getFooterMeta, getFooterView, getSettingsView, previewContent } =
    await import('./productionStitchAssets');

  mountedShell = mountProductionStitchShell({
    controller,
    initialOptions: stored,
    ...(dependencies?.fileSystemAccess ? { fileSystemAccess: dependencies.fileSystemAccess } : {}),
    getFooterMeta,
    getFooterView,
    getSettingsView,
    previewContent,
    messages: resource?.messages ?? null,
    language: (resource?.language ?? 'zh-CN') as Language,
    ...(runtime ? { runtime } : {}),
    ...(usageStatsClient ? { usageStatsClient } : {}),
    storage,
    optionsRepository: repository,
    messagingRepository: resolveRepository<IMessagingRepository>(DI_TOKENS.IMessagingRepository),
    changeLanguage: async (language) => {
      await i18nController.changeLanguage(language);
      const next = applyOptionsI18n(i18nController);
      return {
        messages: next?.messages ?? null,
        language: (next?.language ?? language) as Language
      };
    }
  });
  registerCleanup(bindProductionStitchAuthoritativeRebase(controller, mountedShell));
  registerCleanup(() => {
    teardownMountedShell();
  });

  mountedShell.refreshOptions(controller.getSnapshot?.() ?? stored);
  await applyOptionsSnapshot();
  const { showRoutingReview } = await import('./routingReview');
  registerCleanup(await showRoutingReview(storage, repository, await getOptionsMessages()));
  await trackInitialOptionsTelemetry();
}

async function applyOptionsSnapshot(): Promise<void> {
  const migrationNotice = consumeYamlMigrationNotice();
  if (migrationNotice) {
    const msgs = await getOptionsMessages();
    const text =
      msgs.yamlConfigMigrated ?? 'YAML field configuration has been migrated to the latest format.';
    showStatusMessage('success', { key: migrationNotice, text });
  }
}

function registerCleanup(handler: CleanupFn | null | undefined): void {
  if (typeof handler === 'function') {
    cleanupHandlers.push(handler);
  }
}

function ensureUnloadCleanup(): void {
  if (unloadCleanupRegistered) {
    return;
  }
  const handoffOnPageExit = (event: Event): void => {
    // beforeunload can be cancelled, and a cached document can resume its normal queue.
    const terminal = event.type === 'pagehide' && !('persisted' in event && event.persisted);
    void optionsController
      ?.flushPendingAutoSave(terminal ? 'pagehide' : undefined)
      .catch((error) => {
        console.error('[Options] page-exit durability handoff failed:', error);
      });
  };

  window.addEventListener('pagehide', handoffOnPageExit);
  window.addEventListener('beforeunload', handoffOnPageExit);
  cleanupHandlers.push(() => {
    window.removeEventListener('pagehide', handoffOnPageExit);
    window.removeEventListener('beforeunload', handoffOnPageExit);
  });
  unloadCleanupRegistered = true;
}
async function disposeCleanupHandlers(): Promise<void> {
  await optionsController?.flushPendingAutoSave();
  while (cleanupHandlers.length > 0) {
    const handler = cleanupHandlers[cleanupHandlers.length - 1];
    try {
      await handler?.();
      cleanupHandlers.pop();
    } catch (error) {
      console.error('[Options] cleanup failed:', error);
      throw error;
    }
  }
  unloadCleanupRegistered = false;
}

function teardownMountedShell(): void {
  if (!mountedShell) {
    return;
  }
  const currentShell = mountedShell;
  mountedShell = null;
  try {
    currentShell.cleanup();
  } catch (error) {
    console.error('[Options] Stitch shell cleanup failed:', error);
  }
}
