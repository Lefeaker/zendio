import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';

const ROOT = process.cwd();

export const MAX_LINE_BUDGETS = new Map([
  // First crossing of 250 lines for multipart playback, controls and recovery.
  ['src/content/shared/panels/sessionPanelRecovery.ts', 254],
  ['src/content/video/platforms/bilibiliMedia.ts', 297],
  ['src/content/video/sessionDom.ts', 327],
  ['src/content/video/videoSessionControllers.ts', 260],
  // Two-step timestamp deletion uses the same durable capture mutation transaction.
  ['src/content/video/videoSessionCaptureMutations.ts', 261],
  // Notebook editing shares the existing panel, draft and export owners.
  // The two translated mode names also add two generated message declarations.
  ['src/content/reader/ui/ReaderDialogPanel.ts', 268],
  ['src/content/video/ui/VideoDialogPanel.ts', 267],
  ['src/content/video/videoSessionDraftSync.ts', 252],
  // Image capture stays with its transcript/resource owners; exact measured sizes.
  // This registers semantic guards and static SVG validation, not runtime budget changes.
  ['src/content/extractors/aiChatDocumentPreparer.ts', 322],
  ['src/content/extractors/aiChatImagePreparation.ts', 289],
  ['src/shared/attachments/aiChatImageBytes.ts', 308],
  // Grok traversal advances through already mounted rows while preserving overlap.
  // Register the cohesive owner's exact size; runtime and build limits stay fixed.
  ['src/content/extractors/grokDocumentPreparer.ts', 291],
  // 2026-10-18: block/container source offsets remain in their existing lexer;
  // link grammar consumes this metadata without reserializing Markdown.
  ['src/shared/attachments/clipAttachmentMarkdown.ts', 270],
  // 2026-10-16: encoded attachment URL collision handling, propagation of the
  // existing request deadline and mounted connection-result invalidation remain
  // in their existing owners. Only measured physical-line registrations change.
  ['src/options/app/productionStitchActionGroups.ts', 252],
  // 2026-10-15: stable export time stays in session/export owners; network deadline
  // checks stay in existing processor/transport owners. Exact physical-line changes
  // and one generated diagnostics key are reviewed together; no byte/runtime gate moves.
  // 2026-09-11: document ownership and retry state remain with their existing
  // owners. Review the accepted lifecycle changes as a whole, without slicing
  // coherent functions solely to stay below the 250-line discovery threshold.
  ['src/background/listeners/sessionDraftMessages.ts', 260],
  ['src/background/services/sessionDraftOwnerLivenessProbe.ts', 347],
  ['src/background/services/sessionDraftStore.ts', 274],
  ['src/background/services/sessionDraftStoreMutations.ts', 284],
  ['src/content/reader/readerSessionDraftController.ts', 278],
  ['src/shared/sessionDrafts/index.ts', 251],
  ['src/shared/sessionDrafts/pageIdentity.ts', 251],
  ['src/i18n/generated/localeRegistry.generated.ts', 8899],
  ['src/i18n/generated/schemaMessages.generated.ts', 481],
  // Upgrade tutorial invitation adds five runtime message declarations.
  // v0.3.4 release notes add seven generated schema/message declarations.
  // 2026-06-29 v0.2.1 changelog sync: schema core now carries the accepted
  // Options/Stitch release-note keys in addition to existing resource copy.
  // v0.3.5 adds six generated release-note declarations in both dictionaries.
  // v0.4.1 adds exactly four generated changelog keys to both dictionaries.
  ['src/i18n/generated/schemaCore.generated.ts', 492],
  // 2026-07-20 selection-trigger policy: generated runtime messages carry the
  // explicit disabled, direct, and modifier mode copy plus diagnostics copy.
  // 2026-10-01: learning walkthrough and guided practice add 74 message declarations.
  // 2026-10-02: AI configuration adds 29 declarations; existing mutation and mount
  // owners below retain their guarded-patch and browser-context responsibilities.
  // Compact review and first-run navigation add three catalog labels.
  // Options topics add 18 labels/descriptions; existing shell/navigation owners
  // below forward explicit section navigation to the guide.
  // Four generated multipart labels for confirmation, switching, ownership and missing frames.
  ['src/i18n/generated/messages.generated.ts', 1394],
  ['src/i18n/generated/locales/fr.generated.ts', 785],
  ['src/i18n/generated/locales/es-419.generated.ts', 777],
  ['src/i18n/generated/locales/es-ES.generated.ts', 777],
  ['src/i18n/generated/locales/de.generated.ts', 776],
  ['src/i18n/generated/locales/it.generated.ts', 769],
  ['src/i18n/generated/locales/pt-BR.generated.ts', 769],
  ['src/i18n/generated/locales/ru.generated.ts', 767],
  ['src/i18n/generated/locales/en.generated.ts', 744],
  ['src/i18n/generated/locales/ja.generated.ts', 744],
  ['src/i18n/generated/locales/ko.generated.ts', 732],
  ['src/i18n/generated/locales/zh-CN.generated.ts', 695],
  ['src/i18n/generated/locales/zh-TW.generated.ts', 690],
  ['src/options/stitch/content.ts', 841],
  ['src/options/yaml-config-editor/view.ts', 746],
  // 2026-06-23 P05 Options/Stitch decomposition: extracted YAML row DOM
  // rendering keeps the public YAML editor facade stable.
  ['src/options/yaml-config-editor/fieldRowsView.ts', 257],
  // 2026-06-23 P05 Options/Stitch decomposition: domain override table
  // rendering moved behind the YAML editor facade.
  ['src/options/yaml-config-editor/domainRulesView.ts', 282],
  // 2026-06-20 Options/onboarding closeout: current Stitch schema type surface
  // includes the accepted resource modal and first-run setup contracts.
  ['src/options/stitch/types.ts', 771],
  // 2026-06-23 P05 Options/Stitch decomposition: schema/context type owner
  // carries the browser-target field while the legacy type path remains a facade.
  ['src/options/stitch/types/schemaTypes.ts', 366],
  ['src/options/stitch/ui/components.ts', 592],
  ['src/third_party/ai-chat-exporter/platforms/gemini.ts', 576],
  // 2026-06-25 AI chat parser P09 repair: Perplexity keeps readable
  // selector arrays; the explicit budget tracks the restored parser hotspot.
  ['src/third_party/ai-chat-exporter/platforms/perplexity.ts', 281],
  ['src/ui/stitch-surfaces/builders/surfaces.ts', 558],
  // 2026-06-23 P05 Options/Stitch decomposition: shared surface chrome
  // helpers back the stable surface-builder facade.
  ['src/ui/stitch-surfaces/builders/surfaceChrome.ts', 275],
  ['src/shared/attachments/videoScreenshotAttachmentTemplates.ts', 560],
  ['src/options/app/productionStitchStateMapper.ts', 517],
  // 2026-06-23 P05 Options/Stitch decomposition: pure theme/state seed
  // mapping moved behind the production state mapper facade.
  ['src/options/app/stateMapper/themeStateMapper.ts', 206],
  ['src/content/clipper/components/clipperDialogController.ts', 511],
  ['src/content/reader/services/highlightManager.ts', 505],
  ['src/shared/di/serviceRegistry.ts', 496],
  // 2026-06-12 P03b: accepted P02 telemetry contract schema growth.
  ['src/shared/analytics/eventCatalog.ts', 541],
  // 2026-06-13 GA P01: schema-owned contract replaces duplicated catalog and
  // sanitizer tables; current exact schema hotspot budget is the new source of truth.
  ['src/shared/analytics/schema/analyticsSchema.ts', 527],
  ['src/content/video/sessionOperations.ts', 603],
  ['src/content/video/platforms/bilibiliRichText.ts', 302],
  ['src/content/video/platforms/bilibiliPlatformObserver.ts', 286],
  // 2026-06-20 Options/onboarding closeout: keep current video prompt lifecycle
  // line count explicit so the hotspot gate reaches later CI checks.
  ['src/content/video/videoPromptLifecycle.ts', 491],
  ['src/shared/analytics/analyticsSanitizers.ts', 460],
  ['src/background/pipelines/connectionTest.ts', 697],
  ['src/onboarding/bootstrap.ts', 556],
  ['src/background/services/notifications.ts', 452],
  ['src/background/trialLifecycle.ts', 276],
  ['src/shared/config/optionsMerger.ts', 406],
  ['src/dev/localVaultWriteHarness.ts', 411],
  // 2026-06-11: Session mutation architecture adds fail-closed terminal draft
  // finalization and shared transaction plumbing across reader/video surfaces.
  ['src/content/video/videoSessionRuntime.ts', 584],
  // 2026-06-13 final combined integration: queue now carries explicit visible
  // capture request tracking while preserving the lazy screenshot preparation split.
  ['src/content/video/videoScreenshotPreparationQueue.ts', 401],
  // 2026-11-17: schema/model and persistence owners move out of content;
  // legacy index I/O stays with the legacy adapter. Runtime budgets are unchanged.
  // 2026-06-14 video screenshot cache P02: storage repository is lazy-owned by
  // draft restore/write-through milestones and keeps image bytes outside drafts.
  ['src/infrastructure/videoScreenshotCache/repository.ts', 423],
  ['src/shared/videoScreenshotCache/types.ts', 319],
  ['src/infrastructure/videoScreenshotCache/legacyRepository.ts', 268],
  // 2026-06-17 video screenshot cache P09: background-owned IndexedDB blob store
  // keeps screenshot bytes outside storage.local and owns the DOM IDB facade.
  ['src/infrastructure/videoScreenshotCache/indexedDbStore.ts', 400],
  ['src/shared/storage/indexedDbTypes.ts', 252],
  // 2026-06-17 video screenshot cache main integration: draft screenshot restore,
  // terminal cleanup, and best-effort cache maintenance stay in a focused helper.
  ['src/content/video/videoSessionDraftScreenshotCache.ts', 251],
  // 2026-06-13 final combined integration: request state moved out of the lazy
  // coordinator and now tracks explicit visible requests so dependency-cruiser can
  // enforce the screenshot preparation split without cycles.
  ['src/content/video/videoScreenshotPreparationRequestStore.ts', 294],
  ['src/content/video/videoScreenshotPreparationCoordinator.ts', 147],
  ['src/content/video/videoScreenshotPreparationQueueOwner.ts', 180],
  // Reader startup shares the mutation queue and presents the selection before draft recovery.
  ['src/content/reader/session.ts', 655],
  ['src/content/video/videoControlBarButton.ts', 299],
  // 2026-06-20 support-link closeout: runtime surface copy now uses the shared
  // Zendio link registry while preserving the existing surface renderer split.
  ['src/content/stitch/runtimeSurfaceContent.ts', 409],
  ['src/options/components/infrastructure/listBuilder.ts', 378],
  ['src/shared/exportDestination.ts', 369],
  // 2026-09-14: full path tooltips stay with the shared destination DOM reconciler.
  ['src/content/shared/exportDestinationDom.ts', 257],
  // 2026-06-13 final combined integration: screenshot status dots and add-note
  // focus/layout regressions are covered in the panel while retaining the current UI.
  ['src/options/app/productionStitchPersistence.ts', 379],
  ['src/shared/analytics/analyticsConfigContract.ts', 40],
  ['src/shared/analytics/analyticsRuntimeConfig.ts', 190],
  ['src/shared/errors/analytics/analyticsConfig.ts', 330],
  ['src/dev/contentOrchestratorHarness.ts', 359],
  ['src/options/app/productionStitchShellActionRuntime.ts', 358],
  ['src/background/services/obsidianWriter.ts', 428],
  ['src/background/vault-router.ts', 422],
  ['src/shared/state/globalStateManager.ts', 345],
  ['src/content/reader/sessionOperations.ts', 836],
  ['src/i18n/config.ts', 343],
  ['src/content/ui/supportPrompt.ts', 345],
  ['src/options/services/connectionTester.ts', 368],
  ['src/shared/config/provider.ts', 325],
  ['src/shared/errors/analytics/googleAnalyticsReporter.ts', 260],
  ['src/content/video/platforms/baseVideoPlatform.ts', 291],
  ['src/shared/errors/analytics/dataSanitizer.ts', 316],
  ['src/content/video/videoPromptMountLifecycle.ts', 313],
  // 2026-06-20 Options/onboarding closeout: diagnostics remains a current
  // production hotspot and is tracked at its exact branch line count.
  ['src/options/components/diagnostics.ts', 627],
  // 2026-06-23 P05 Options/Stitch decomposition: diagnostics rendering and
  // fix actions moved behind the diagnostics facade without changing exports.
  ['src/options/components/diagnostics/diagnosticsRenderer.ts', 85],
  // 2026-06-23 P05 Options/Stitch decomposition: diagnostics model building
  // moved behind the diagnostics facade as the production report owner.
  ['src/options/components/diagnostics/diagnosticsModel.ts', 325],
  ['src/options/state/vaultRouterStore.ts', 308],
  ['src/components/trial-notice.ts', 376],
  ['src/content/clipper/services/contextCapture.ts', 305],
  // 2026-06-12 P03: video session draft ownership moved into a focused controller.
  ['src/content/video/videoSessionDraftController.ts', 417],
  ['src/options/app/productionStitchActions.ts', 302],
  ['src/options/app/productionStitchLocalization.ts', 350],
  ['src/options/app/vaultConnectionTests.ts', 290],
  ['src/options/stitch/schema/settings/overview.ts', 429],
  ['src/options/stitch/schema/settings/capture-behavior.ts', 271],
  ['src/content/video/videoPromptRenderer.ts', 291],
  ['src/options/stitch/schema/settings/output.ts', 333],
  ['src/content/reader/utils/markdownBuilder.ts', 297],
  ['src/options/app/productionStitchShellState.ts', 254],
  ['src/content/bootstrap.ts', 252],
  ['src/platform/chrome/contextMenus.ts', 285],
  ['src/content/shared/panels/sessionPanelResize.ts', 284],
  // Learning records the actual write receipt and download IDs at both existing commit points.
  ['src/background/application/clipProcessor.ts', 644],
  // Guided practice owns one observer/receipt lifecycle; keep its exact source budget.
  ['src/onboarding/practiceCoach.ts', 315],
  // Vault practice adds browser-specific setup and actual-destination completion UI.
  ['src/onboarding/practiceView.ts', 258],
  ['src/infrastructure/restClient.ts', 332],
  ['src/platform/chrome/localVaultCore.ts', 356],
  ['src/shared/services/yamlConfigSanitize.ts', 277],
  // 2026-08-11 U02A owner transfer/current truth: keep the legacy Options
  // renderer at 286 lines and register its runtime successor at 276 lines.
  ['src/options/stitch/render/nodeRenderers.ts', 286],
  ['src/ui/stitch-runtime/render/nodeRenderers.ts', 276],
  ['src/third_party/ai-chat-exporter/shared/markdownLanguage.ts', 273],
  ['src/options/stitch/schema/settings/capture-sources.ts', 272],
  ['src/options/yaml-config-editor/validation.ts', 269],
  ['src/background/llm/classifier.ts', 280],
  // 2026-06-13 final combined integration: runtime messages own the visible-tab
  // screenshot request boundary used by video export preparation.
  ['src/background/listeners/runtimeMessages.ts', 374],
  ['src/background/services/usageStats.ts', 266],
  ['src/background/services/optionsMutationCoordinator.ts', 370],
  ['src/options/state/optionsStore.ts', 319],
  ['src/background/application/videoScreenshotAttachmentPlanner.ts', 269],
  ['src/third_party/ai-chat-exporter/platforms/tongyi.ts', 274],
  ['src/options/utils/localizedText.ts', 264],
  ['src/options/services/connectionTestRunner.ts', 338],
  ['src/content/video/sessionPlatformController.ts', 260],
  ['src/content/runtime/contentMessageHandlers.ts', 259],
  ['src/i18n/adapters/domBindingAdapter.ts', 257],
  ['src/background/listeners/contextMenusCoordinator.ts', 258],
  ['src/content/runtime/contentLazyRuntime.ts', 258],
  // 2026-06-18 options support closeout: modal link rendering and QR overlay
  // wiring live in the shared content renderer to keep Stitch schemas declarative.
  ['src/options/stitch/render/contentRenderers.ts', 406],
  // 2026-06-20 Options/onboarding closeout: shell builder ownership stays in
  // the render layer and is now tracked once it crosses the hotspot threshold.
  ['src/options/stitch/render/shellBuilders.ts', 257],
  ['src/shared/guards/dom.ts', 256],
  ['src/content/reader/services/exporter.ts', 255],
  ['src/content/video/fragmentHighlighter.ts', 254],
  ['src/options/app/productionStitchShellMount.ts', 277],
  ['src/options/app/productionStitchRenderLifecycle.ts', 257],
  // 2026-06-19 Options YAML editor stabilization: row aggregation, editable
  // domain override cells, and scroll-target ownership stay in this row model.
  ['src/options/yaml-config-editor/rowModel.ts', 269],
  ['src/options/app/bootstrap.ts', 251],
  ['src/options/stitch/schema/resources/onboarding.ts', 251],
  // 2026-06-20 onboarding closeout: Chrome/Firefox first-run setup guidance
  // keeps Local Folder and REST fallback instructions centralized here.
  ['src/options/stitch/schema/resources/setup-guide.ts', 255],
  ['src/third_party/ai-chat-exporter/platforms/chatgptMessages.ts', 253],
  ['src/third_party/ai-chat-exporter/platforms/kimi.ts', 306],
  ['src/i18n/catalog/languages.ts', 280],
  ['src/content/sessionDrafts/sessionDraftRepository.ts', 398],
  ['src/content/reader/sessionDrafts.ts', 306],
  ['src/utils/trial-manager.ts', 363],
  ['src/content/runtime/localVaultPermissionFrame.ts', 345],
  ['src/content/extractors/aiChatExtractor.ts', 305],
  ['src/content/ui/supportPromptMessages.ts', 301],
  // 2026-06-18 options support closeout: runtime support prompt toast lifecycle
  // was split into a dedicated controller with deterministic cleanup.
  ['src/content/ui/supportPrompt/SupportPromptToastController.ts', 300],
  // 2026-06-18 options support closeout: task-success surface owns the feedback
  // and support schema copy used by production runtime previews.
  ['src/ui/stitch-surfaces/surfaces/task-success.ts', 277],
  // 2026-06-23 P05 Options/Stitch decomposition: runtime surface content moved
  // out of the monolithic Stitch content seed behind the stable facade.
  ['src/options/stitch/content/runtimeSurfaceContent.ts', 283],
  // Explicit write success/failure acknowledgement keeps the existing pipeline owner.
  ['src/background/pipelines/clipPipeline.ts', 270],
  // 2026-06-19 Options shortcut copy stabilization: platform-aware modifier
  // labels and keyboard mappings are centralized for Options rendering.
  ['src/options/app/fragmentModifierOptions.ts', 277],
  // 2026-06-19 Options YAML editor stabilization: preview generation is owned
  // by current editor state plus active content-type/filter selection.
  ['src/options/yaml-config-editor/preview.ts', 262],
  // 2026-06-20 onboarding closeout: first-run resources render through a local
  // lightweight modal instead of importing the full Options/Stitch renderer.
  ['src/onboarding/resourceModal.ts', 585],
  // 2026-06-18 GA telemetry acceptance: activation lifecycle, bounded event
  // transport, and release smoke wiring are production hotspots in the final
  // GA integration branch; these budgets are exact current-line gates.
  ['src/background/services/analyticsActivation.ts', 265],
  ['src/background/services/analyticsEvents.ts', 363],
  ['src/shared/analytics/analyticsTransport.ts', 269],
  // Save recovery keeps frozen capture inputs and optional attempt metadata in
  // the existing exporter/draft owners; these are exact reviewed line counts.
  ['src/content/video/videoSessionExporter.ts', 306],
  ['src/content/video/sessionDrafts.ts', 258],
  // 2026-06-18 GA telemetry acceptance: reader/video export shape telemetry
  // adds small guarded hotspots around existing mutation and completion flows.
  ['src/content/video/videoCaptureMutationTransaction.ts', 257]
]);

const PATTERNS = [
  ['deepClone', /\bdeepClone\b/g],
  ['JSON.stringify', /JSON\.stringify/g],
  ['querySelector', /\.querySelector(All)?\(/g],
  ['getElementById', /\.getElementById\(/g],
  ['addEventListener', /\.addEventListener\(/g],
  ['setInterval', /\bsetInterval\(/g],
  ['MutationObserver', /\bMutationObserver\b/g],
  ['ResizeObserver', /\bResizeObserver\b/g]
];

function parseArgs(argv) {
  const options = {
    root: ROOT,
    budgetJson: null
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--root requires a value');
      }
      options.root = value;
      index += 1;
      continue;
    }
    if (arg === '--budget-json') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--budget-json requires a value');
      }
      options.budgetJson = value;
      index += 1;
      continue;
    }
    if (arg === '--check') {
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

function normalizeRelativePath(path) {
  return path.replaceAll('\\', '/');
}

function readBudgetMap(budgetJson) {
  if (!budgetJson) {
    return new Map(MAX_LINE_BUDGETS);
  }

  const parsed = JSON.parse(readFileSync(budgetJson, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--budget-json must contain an object of relative path to line budget');
  }

  return new Map(
    Object.entries(parsed).map(([relativePath, budget]) => {
      if (!Number.isInteger(budget) || budget < 1) {
        throw new Error(`Invalid line budget for ${relativePath}: ${budget}`);
      }
      return [normalizeRelativePath(relativePath), budget];
    })
  );
}

function isSourceModulePath(relativePath) {
  return (
    relativePath.startsWith('src/') &&
    (relativePath.endsWith('.ts') || relativePath.endsWith('.tsx'))
  );
}

function decodeGitPath(pathBuffer) {
  return normalizeRelativePath(new TextDecoder('utf-8', { fatal: true }).decode(pathBuffer));
}

function isMissingPathError(error) {
  return typeof error === 'object' && error !== null && error.code === 'ENOENT';
}

function listCurrentRegularSourceFiles(root) {
  const output = execFileSync(
    'git',
    ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src'],
    { encoding: null }
  );
  const paths = [];
  let start = 0;
  for (let index = 0; index < output.length; index += 1) {
    if (output[index] !== 0) continue;
    if (index > start) paths.push(decodeGitPath(output.subarray(start, index)));
    start = index + 1;
  }
  if (start !== output.length) {
    throw new Error('git ls-files returned a non-NUL-terminated path inventory');
  }

  return [...new Set(paths)]
    .filter((relativePath) => {
      try {
        return lstatSync(join(root, relativePath)).isFile();
      } catch (error) {
        if (isMissingPathError(error)) return false;
        throw error;
      }
    })
    .sort((left, right) => left.localeCompare(right));
}

function countMatches(source) {
  return Object.fromEntries(
    PATTERNS.map(([label, pattern]) => [label, [...source.matchAll(pattern)].length])
  );
}

export function countPhysicalLines(source) {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source, 'utf8');
  if (bytes.length === 0) return 0;
  let lineCount = bytes[bytes.length - 1] === 0x0a ? 0 : 1;
  for (const byte of bytes) {
    if (byte === 0x0a) lineCount += 1;
  }
  return lineCount;
}

function countByteOccurrences(source, needle) {
  let count = 0;
  let offset = 0;
  while (offset <= source.length - needle.length) {
    const index = source.indexOf(needle, offset);
    if (index < 0) break;
    count += 1;
    offset = index + needle.length;
  }
  return count;
}

function decodeSource(source, relativePath) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(source);
  } catch {
    throw new Error(`Source file is not valid UTF-8: ${relativePath}`);
  }
}

export function collectPerformanceHotspots({
  root = ROOT,
  budgets = new Map(MAX_LINE_BUDGETS),
  currentFiles = listCurrentRegularSourceFiles(root)
} = {}) {
  const sourceFiles = currentFiles.filter(isSourceModulePath);
  const trackedSourceSet = new Set(sourceFiles);
  const staleBudgetPaths = [...budgets.keys()].filter(
    (relativePath) => !trackedSourceSet.has(relativePath)
  );
  const fileBuffers = new Map(
    currentFiles.map((relativePath) => [relativePath, readFileSync(join(root, relativePath))])
  );
  const sourceRows = sourceFiles.map((relativePath) => {
    const sourceBuffer = fileBuffers.get(relativePath);
    const source = decodeSource(sourceBuffer, relativePath);
    return {
      relativePath,
      lineCount: countPhysicalLines(sourceBuffer),
      counters: countMatches(source),
      lineBudget: budgets.get(relativePath)
    };
  });
  const rows = sourceRows
    .filter((row) => row.lineCount > 250)
    .sort(
      (left, right) =>
        right.lineCount - left.lineCount || left.relativePath.localeCompare(right.relativePath)
    );

  const missingBudgetPaths = rows
    .filter((row) => row.lineBudget === undefined)
    .map((row) => row.relativePath);
  const exceededBudgetRows = sourceRows.filter(
    (row) => row.lineBudget !== undefined && row.lineCount > row.lineBudget
  );
  const prettierIgnoreToken = Buffer.from('prettier-ignore', 'utf8');
  const prettierIgnoreRows = currentFiles
    .map((relativePath) => ({
      relativePath,
      count: countByteOccurrences(fileBuffers.get(relativePath), prettierIgnoreToken)
    }))
    .filter((row) => row.count > 0);
  const prettierIgnoreCount = prettierIgnoreRows.reduce((total, row) => total + row.count, 0);

  return {
    rows,
    currentRegularFileCount: currentFiles.length,
    sourceFileCount: sourceFiles.length,
    dynamicHotspotCount: rows.length,
    registeredBudgetCount: budgets.size,
    missingBudgetPaths,
    staleBudgetPaths,
    exceededBudgetRows,
    prettierIgnoreRows,
    prettierIgnoreCount,
    ok:
      prettierIgnoreCount === 0 &&
      missingBudgetPaths.length === 0 &&
      staleBudgetPaths.length === 0 &&
      exceededBudgetRows.length === 0
  };
}

export function formatPerformanceHotspots(report) {
  const lines = report.rows.map((row) => {
    const counters = PATTERNS.map(([label]) => `${label}=${row.counters[label]}`).join(', ');
    return `${row.relativePath}: lines=${row.lineCount}, ${counters}`;
  });

  lines.push(
    `dynamic hotspot coverage: sourceFiles=${report.sourceFileCount}, hotspotsOver250=${report.dynamicHotspotCount}, registeredLineBudgets=${report.registeredBudgetCount}, currentRegularFiles=${report.currentRegularFileCount}`,
    `violations: prettierIgnore=${report.prettierIgnoreCount}, missing=${report.missingBudgetPaths.length}, stale=${report.staleBudgetPaths.length}, exceeded=${report.exceededBudgetRows.length}`
  );

  return lines.join('\n');
}

function printFailures(report) {
  if (report.prettierIgnoreRows.length > 0) {
    console.error(
      `prettier-ignore suppressions found in current src files:\n${report.prettierIgnoreRows
        .map((row) => `- ${row.relativePath}: ${row.count}`)
        .join('\n')}`
    );
  }
  if (report.missingBudgetPaths.length > 0) {
    console.error(
      `Missing line budgets for dynamically discovered hotspots:\n${report.missingBudgetPaths
        .map((relativePath) => `- ${relativePath}`)
        .join('\n')}`
    );
  }
  if (report.staleBudgetPaths.length > 0) {
    console.error(
      `Stale line budgets reference non-current src files:\n${report.staleBudgetPaths
        .map((relativePath) => `- ${relativePath}`)
        .join('\n')}`
    );
  }
  for (const row of report.exceededBudgetRows) {
    console.error(
      `${row.relativePath} exceeds hotspot line budget: ${row.lineCount} > ${row.lineBudget}`
    );
  }
}

export function runCli(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const report = collectPerformanceHotspots({
    root: options.root,
    budgets: readBudgetMap(options.budgetJson)
  });

  console.log(formatPerformanceHotspots(report));
  if (!report.ok) {
    printFailures(report);
    process.exitCode = 1;
  }
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(entryPoint).href) {
  try {
    runCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
