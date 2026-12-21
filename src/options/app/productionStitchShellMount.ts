import { showDomainErrors } from './productionStitchFormFeedback';
import { createThemeMediaQuery } from './productionStitchStateMapper';
import { installButtonPressScrollGuard } from './productionStitchScrollGuard';
import { createProductionStitchRenderLifecycle } from './productionStitchRenderLifecycle';
import {
  resolveMessagingRepositoryFallback,
  resolveOptionsRepositoryFallback,
  resolveRoot
} from './productionStitchShellState';
import type {
  MountedProductionStitchShell,
  ProductionStitchShellDependencies
} from './productionStitchShellTypes';
import { cleanupProductionStitchShell } from './productionStitchShellTeardown';
import {
  createProductionStitchMutator,
  resolveProductionDomainEntries,
  syncProductionDomainEntries
} from './productionStitchShellContext';
import { createProductionStitchShellActionRuntime } from './productionStitchShellActionRuntime';
import {
  createProductionStitchRenderDelegates,
  createProductionStitchShellSchemaRenderer
} from './productionStitchShellRenderDelegates';
import type { ProductionStitchRenderLifecycle } from './productionStitchRenderLifecycleTypes';
import { createProductionStitchShellRuntimeServices } from './productionStitchShellRuntimeServices';
import { resolveProductionStitchAssets } from './productionStitchShellAssetResolver';
import { createProductionStitchShellMutableState } from './productionStitchShellMutableState';
import { createProductionStitchAssetUrlResolver } from './productionStitchAssetUrlResolver';
import { createUnavailableUsageStatsClient } from './usage-dashboard/usageStatsClient';
import { createProductionStitchAuthoritativeRebase } from './productionStitchAuthoritativeRebase';
import type { mountSettingsTour } from './settingsTour';

export function mountProductionStitchShellFromDependencies({
  root,
  controller,
  initialOptions = null,
  getFooterMeta,
  getFooterView,
  getSettingsView,
  previewContent,
  language,
  messages = null,
  changeLanguage,
  optionsRepository,
  messagingRepository,
  usageStatsClient,
  storage,
  runtime,
  resolveAssetUrl: providedResolveAssetUrl,
  fileSystemAccess,
  browserTarget: providedBrowserTarget,
  now
}: ProductionStitchShellDependencies): MountedProductionStitchShell {
  const stitchAssets = resolveProductionStitchAssets({
    previewContent,
    getFooterMeta,
    getFooterView,
    getSettingsView
  });
  const mountRoot = resolveRoot(root);
  const buttonPressScrollGuard = installButtonPressScrollGuard(mountRoot);
  const resolvedOptionsRepository = optionsRepository ?? resolveOptionsRepositoryFallback();
  const resolvedMessagingRepository = messagingRepository ?? resolveMessagingRepositoryFallback();
  const resolvedUsageStatsClient = usageStatsClient ?? createUnavailableUsageStatsClient();
  const resolveAssetUrl =
    providedResolveAssetUrl ?? createProductionStitchAssetUrlResolver(runtime);
  const browserTarget = providedBrowserTarget ?? runtime?.getBrowserTarget() ?? 'chrome';
  const canChooseFolder = browserTarget !== 'firefox' && (fileSystemAccess?.isSupported() ?? true);
  const shellState = createProductionStitchShellMutableState({
    initialOptions,
    previewContent: stitchAssets.previewContent,
    language,
    messages,
    localFolderSupported: canChooseFolder,
    browserTarget
  });
  const themeMediaQuery = createThemeMediaQuery();
  let shellActive = true;
  let settingsTour: ReturnType<typeof mountSettingsTour>;

  let renderLifecycle: ProductionStitchRenderLifecycle | null = null;
  const renderDelegates = createProductionStitchRenderDelegates(() => renderLifecycle);
  const {
    createSchemaContext,
    getAppData,
    getCurrentLanguage,
    getCurrentMessages,
    getDomainMappingRows,
    getDraft,
    getState,
    resetOptions,
    setDomainMappingRows,
    setState
  } = shellState;
  const {
    applySystemThemePreferenceChange,
    openResource,
    render,
    renderAndWait,
    renderActiveResourceModal,
    scrollToPanel,
    syncHighlightThemeControls,
    syncModifierControls,
    syncPreviewThemeControls
  } = renderDelegates;
  const mutate = createProductionStitchMutator({ getState, render });

  const { persistence, storageController, widgetHost } = createProductionStitchShellRuntimeServices(
    {
      controller,
      optionsRepository: resolvedOptionsRepository,
      browserTarget,
      ...(fileSystemAccess ? { fileSystemAccess } : {}),
      localFolderSupported: canChooseFolder,
      messagingRepository: resolvedMessagingRepository,
      usageStatsClient: resolvedUsageStatsClient,
      ...(storage ? { storage } : {}),
      ...(now ? { now } : {}),
      getAppData,
      getCurrentMessages,
      getDraft,
      getState,
      isActive: () => shellActive,
      setAppData: shellState.setAppData,
      setConnectionNotice: shellState.setConnectionNotice,
      setDomainMappingRows,
      setMaintenanceActionNotice: shellState.setMaintenanceActionNotice,
      getConnectionNotice: shellState.getConnectionNotice,
      refreshAppData: shellState.refreshAppData,
      render,
      scheduleDraftSave
    }
  );

  const actionRuntime = createProductionStitchShellActionRuntime({
    ...shellState,
    mountRoot,
    buttonPressScrollGuard,
    controller,
    optionsRepository: resolvedOptionsRepository,
    ...(changeLanguage ? { changeLanguage } : {}),
    mutate,
    currentDomainEntries: () => resolveProductionDomainEntries(getDomainMappingRows()),
    refreshOptions: (options) => mounted.refreshOptions(options),
    render,
    renderAndWait,
    renderActiveResourceModal,
    scheduleDraftSave,
    scrollToPanel: (panelId) => {
      if (!settingsTour?.navigateToPanel(panelId)) scrollToPanel(panelId);
    },
    syncDomainEntries: (entries) => {
      setDomainMappingRows(syncProductionDomainEntries(getDraft(), entries));
      showDomainErrors(mountRoot, entries, getCurrentMessages());
    },
    syncHighlightThemeControls,
    syncModifierControls,
    syncPreviewThemeControls,
    openResource,
    persistence,
    storageController,
    widgetHost
  });

  function dispatch(actionId: string, args: unknown[] = [], value?: unknown, event?: Event): void {
    actionRuntime.dispatch(actionId, args, value, event);
  }
  const schemaRenderer = createProductionStitchShellSchemaRenderer({
    createSchemaContext,
    dispatch,
    mutate,
    render,
    resolveAssetUrl,
    widgetHost
  });

  renderLifecycle = createProductionStitchRenderLifecycle({
    onPanelNavigate: (panelId) => settingsTour?.navigateToPanel(panelId) ?? false,
    getFooterMeta: stitchAssets.getFooterMeta,
    getFooterView: stitchAssets.getFooterView,
    mountRoot,
    getAppData,
    getCurrentLanguage,
    getSettingsView: stitchAssets.getSettingsView,
    getState,
    setState,
    createSchemaContext,
    dispatch,
    resolveAssetUrl,
    schemaRenderer,
    widgetHost
  });

  function scheduleDraftSave(): void {
    shellState.refreshAppData();
    persistence.restoreUsageStatsView();
    controller.scheduleAutoSave(() => widgetHost.collectDraftWithWidgets('autosave'));
  }
  const rebaseOptions = createProductionStitchAuthoritativeRebase({
    resetOptions,
    afterReset: persistence.restoreUsageStatsView.bind(persistence),
    getRenderProtectionKeys: widgetHost.getRenderProtectionKeys.bind(widgetHost),
    reconcileRenderProtection: widgetHost.reconcileRenderProtection.bind(widgetHost),
    render: renderDelegates.render
  });

  const mounted: MountedProductionStitchShell = {
    cleanup() {
      shellActive = false;
      settingsTour?.dispose();
      actionRuntime.dispose();
      renderLifecycle?.cleanup();
      cleanupProductionStitchShell({
        mountRoot,
        buttonPressScrollGuard,
        themeMediaQuery,
        applySystemThemePreferenceChange,
        schemaRenderer,
        widgetHost
      });
    },
    collectDraft() {
      return widgetHost.collectDraftWithWidgets();
    },
    rebaseOptions,
    refreshOptions(options = null) {
      resetOptions(options);
      persistence.restoreUsageStatsView();
      widgetHost.resetDirty();
      renderDelegates.render('all-invariant-recovery');
    },
    setMessages(nextMessages, nextLanguage) {
      shellState.setLanguageResource({
        messages: nextMessages,
        language: nextLanguage
      });
      renderDelegates.render('locale-schema');
      settingsTour?.refresh();
    }
  };
  themeMediaQuery.addEventListener?.('change', applySystemThemePreferenceChange);

  const initialPanel =
    mountRoot.ownerDocument.defaultView?.location.hash.match(/^#section-(.+)$/)?.[1];
  void renderAndWait('all-invariant-recovery').then(({ status }) => {
    if (
      shellActive &&
      status === 'rendered' &&
      initialPanel &&
      getAppData().nav.some(({ id }) => id === initialPanel)
    ) {
      scrollToPanel(initialPanel);
    }
    if (
      shellActive &&
      status === 'rendered' &&
      mountRoot.ownerDocument.defaultView?.location.search.includes('guide=')
    ) {
      void import('./settingsTour')
        .then(({ mountSettingsTour }) => {
          if (shellActive)
            settingsTour = mountSettingsTour({
              root: mountRoot,
              localFolderSupported: canChooseFolder,
              firefox: browserTarget === 'firefox',
              getMessages: getCurrentMessages,
              scrollToPanel
            });
        })
        .catch((error) => console.warn('[Options] Failed to load settings tour:', error));
    }
  });
  void persistence.loadUsageStatsFromStorage();
  return mounted;
}
