import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const TARGET_BUDGETS: Record<string, number> = {
  'src/background/services/optionsMutationCoordinator.ts': 360,
  'src/content/video/videoScreenshotPreparationCoordinator.ts': 147,
  'src/content/video/videoScreenshotPreparationQueueOwner.ts': 180,
  'src/options/state/optionsStore.ts': 319,
  'src/shared/analytics/analyticsConfigContract.ts': 40,
  'src/shared/analytics/analyticsRuntimeConfig.ts': 190,
  'src/shared/errors/analytics/analyticsConfig.ts': 330
};

const CHANGED_BUDGET_PATHS = new Set([
  'src/background/services/optionsMutationCoordinator.ts',
  'src/content/video/videoScreenshotPreparationQueueOwner.ts',
  'src/options/state/optionsStore.ts',
  'src/shared/analytics/analyticsConfigContract.ts',
  'src/shared/analytics/analyticsRuntimeConfig.ts',
  'src/shared/errors/analytics/analyticsConfig.ts',
  'src/shared/errors/analytics/analyticsConfig.template.ts'
]);

describe('report-performance-hotspots', () => {
  const toolPath = resolve('tools/report-performance-hotspots.mjs');

  function createFixtureRepo(files: Record<string, string>) {
    const root = mkdtempSync(join(tmpdir(), 'aiiinob-hotspots-'));

    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    for (const [relativePath, source] of Object.entries(files)) {
      const fullPath = join(root, relativePath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, source);
    }
    execFileSync('git', ['add', 'src'], { cwd: root, stdio: 'ignore' });

    return root;
  }

  function createSourceWithLines(lineCount: number) {
    return Array.from(
      { length: lineCount },
      (_, index) => `export const line${index} = ${index};`
    ).join('\n');
  }

  function writeBudgets(root: string, budgets: Record<string, number>): string {
    const budgetPath = join(root, 'budgets.json');
    writeFileSync(budgetPath, JSON.stringify(budgets));
    return budgetPath;
  }

  function runTool(root: string, budgetPath: string): string {
    return execFileSync(process.execPath, [toolPath, '--root', root, '--budget-json', budgetPath], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
  }

  function readRegisteredBudgets(): Map<string, number> {
    const source = readFileSync(toolPath, 'utf8');
    return new Map(
      [...source.matchAll(/\['([^']+)', (\d+)\]/gu)].map((match) => [
        match[1] ?? '',
        Number(match[2])
      ])
    );
  }

  it('counts physical lines without adding a phantom final line', () => {
    const moduleUrl = pathToFileURL(toolPath).href;
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `const { countPhysicalLines } = await import(${JSON.stringify(moduleUrl)}); process.stdout.write(JSON.stringify(['', 'one', 'one\\n', 'one\\ntwo', 'one\\ntwo\\n', 'one\\r\\ntwo\\r\\n'].map(countPhysicalLines)));`
      ],
      { encoding: 'utf8', stdio: 'pipe' }
    );
    expect(JSON.parse(output)).toEqual([0, 1, 1, 2, 2, 2]);
  });

  it('keeps the exact normalized budget transitions and every other budget unchanged', () => {
    const registeredBudgets = readRegisteredBudgets();
    // The multipart change adds four generated messages and four new hotspots.
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1394);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1390);
    const multipartOwners: Array<[string, number]> = [
      ['src/content/shared/panels/sessionPanelRecovery.ts', 254],
      ['src/content/video/platforms/bilibiliMedia.ts', 297],
      ['src/content/video/sessionDom.ts', 327],
      ['src/content/video/videoSessionControllers.ts', 260]
    ];
    for (const [file, limit] of multipartOwners) {
      expect(registeredBudgets.get(file)).toBe(limit);
      registeredBudgets.delete(file);
    }
    // v0.4.1 adds one summary and three bullets to each generated dictionary.
    expect(registeredBudgets.get('src/i18n/generated/schemaCore.generated.ts')).toBe(492);
    registeredBudgets.set('src/i18n/generated/schemaCore.generated.ts', 488);
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1390);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1386);
    // The v0.4.0 summary and four bullets each add one generated declaration.
    expect(registeredBudgets.get('src/i18n/generated/schemaCore.generated.ts')).toBe(488);
    registeredBudgets.set('src/i18n/generated/schemaCore.generated.ts', 483);
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1386);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1381);
    const notebookChanges: Array<[string, number | null, number]> = [
      ['src/content/video/videoSessionCaptureMutations.ts', null, 261],
      ['src/content/reader/ui/ReaderDialogPanel.ts', null, 268],
      ['src/content/video/ui/VideoDialogPanel.ts', null, 267],
      ['src/content/video/videoSessionDraftSync.ts', null, 252],
      ['src/content/reader/readerSessionDraftController.ts', 275, 278],
      ['src/i18n/generated/messages.generated.ts', 1379, 1381],
      ['src/content/video/videoSessionRuntime.ts', 569, 584],
      ['src/content/reader/session.ts', 648, 655],
      ['src/content/reader/sessionOperations.ts', 824, 836],
      ['src/content/reader/sessionDrafts.ts', 304, 306],
      ['src/content/video/videoSessionExporter.ts', 289, 306],
      ['src/content/video/sessionDrafts.ts', 253, 258]
    ];
    for (const [file, before, after] of notebookChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      if (before === null) registeredBudgets.delete(file);
      else registeredBudgets.set(file, before);
    }
    // Cache owners move without relaxing existing repository/IDB budgets.
    for (const [current, previous, currentBudget, previousBudget] of [
      [
        'src/infrastructure/videoScreenshotCache/repository.ts',
        'src/content/video/videoScreenshotCacheRepository.ts',
        423,
        423
      ],
      [
        'src/infrastructure/videoScreenshotCache/indexedDbStore.ts',
        'src/background/services/videoScreenshotCacheIndexedDbStore.ts',
        400,
        400
      ],
      [
        'src/shared/videoScreenshotCache/types.ts',
        'src/content/video/videoScreenshotCacheTypes.ts',
        319,
        299
      ]
    ] as const) {
      expect(registeredBudgets.get(current)).toBe(currentBudget);
      expect(registeredBudgets.has(previous)).toBe(false);
      registeredBudgets.delete(current);
      registeredBudgets.set(previous, previousBudget);
    }
    expect(
      registeredBudgets.get('src/infrastructure/videoScreenshotCache/legacyRepository.ts')
    ).toBe(268);
    registeredBudgets.delete('src/infrastructure/videoScreenshotCache/legacyRepository.ts');
    // Probe implementation and mutation identity return to their existing service owners.
    expect(registeredBudgets.get('src/background/services/sessionDraftOwnerLivenessProbe.ts')).toBe(
      347
    );
    registeredBudgets.set('src/background/services/sessionDraftOwnerLivenessProbe.ts', 266);
    expect(registeredBudgets.get('src/background/services/sessionDraftStoreMutations.ts')).toBe(
      284
    );
    registeredBudgets.set('src/background/services/sessionDraftStoreMutations.ts', 267);
    // Shared capacity policy and one localized preparation failure.
    expect(registeredBudgets.get('src/content/video/videoSessionExporter.ts')).toBe(289);
    registeredBudgets.set('src/content/video/videoSessionExporter.ts', 275);
    expect(registeredBudgets.get('src/content/extractors/aiChatImagePreparation.ts')).toBe(289);
    registeredBudgets.set('src/content/extractors/aiChatImagePreparation.ts', 288);
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1379);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1378);
    // Native writes own deadline checks and abort-before-close semantics.
    expect(registeredBudgets.get('src/background/services/obsidianWriter.ts')).toBe(428);
    registeredBudgets.set('src/background/services/obsidianWriter.ts', 423);
    expect(registeredBudgets.get('src/platform/chrome/localVaultCore.ts')).toBe(356);
    registeredBudgets.set('src/platform/chrome/localVaultCore.ts', 298);
    // Continuation preflight stays with the existing processor and target adapters.
    expect(registeredBudgets.get('src/background/application/clipProcessor.ts')).toBe(644);
    registeredBudgets.set('src/background/application/clipProcessor.ts', 637);
    expect(registeredBudgets.get('src/infrastructure/restClient.ts')).toBe(332);
    registeredBudgets.set('src/infrastructure/restClient.ts', 289);
    expect(registeredBudgets.get('src/platform/chrome/localVaultCore.ts')).toBe(298);
    registeredBudgets.delete('src/platform/chrome/localVaultCore.ts');
    expect(
      registeredBudgets.get('src/background/services/videoScreenshotCacheIndexedDbStore.ts')
    ).toBe(400);
    registeredBudgets.set('src/background/services/videoScreenshotCacheIndexedDbStore.ts', 331);
    expect(registeredBudgets.get('src/shared/storage/indexedDbTypes.ts')).toBe(252);
    registeredBudgets.delete('src/shared/storage/indexedDbTypes.ts');
    // v0.3.5 adds six generated release-note declarations without changing runtime budgets.
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1378);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1372);
    expect(registeredBudgets.get('src/i18n/generated/schemaCore.generated.ts')).toBe(483);
    registeredBudgets.set('src/i18n/generated/schemaCore.generated.ts', 477);
    // One message owner now distinguishes role chrome from body-owned labels.
    expect(
      registeredBudgets.get('src/third_party/ai-chat-exporter/platforms/chatgptMessages.ts')
    ).toBe(253);
    registeredBudgets.delete('src/third_party/ai-chat-exporter/platforms/chatgptMessages.ts');
    // Image audit fixes share pending acquisitions and preserve nested Kimi message content.
    expect(registeredBudgets.get('src/content/extractors/aiChatImagePreparation.ts')).toBe(288);
    registeredBudgets.set('src/content/extractors/aiChatImagePreparation.ts', 283);
    expect(registeredBudgets.get('src/third_party/ai-chat-exporter/platforms/kimi.ts')).toBe(306);
    registeredBudgets.set('src/third_party/ai-chat-exporter/platforms/kimi.ts', 258);
    // AI image capture adds cohesive owner registrations and one generated error key.
    expect(registeredBudgets.get('src/content/extractors/aiChatDocumentPreparer.ts')).toBe(322);
    registeredBudgets.delete('src/content/extractors/aiChatDocumentPreparer.ts');
    expect(registeredBudgets.get('src/content/extractors/aiChatImagePreparation.ts')).toBe(283);
    registeredBudgets.delete('src/content/extractors/aiChatImagePreparation.ts');
    expect(registeredBudgets.get('src/shared/attachments/aiChatImageBytes.ts')).toBe(308);
    registeredBudgets.delete('src/shared/attachments/aiChatImageBytes.ts');
    expect(registeredBudgets.get('src/content/extractors/grokDocumentPreparer.ts')).toBe(291);
    registeredBudgets.set('src/content/extractors/grokDocumentPreparer.ts', 252);
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1372);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1371);
    expect(registeredBudgets.get('src/content/extractors/aiChatExtractor.ts')).toBe(305);
    registeredBudgets.set('src/content/extractors/aiChatExtractor.ts', 299);
    // Geometry-based traversal adds one newly discovered source owner registration.
    expect(registeredBudgets.get('src/content/extractors/grokDocumentPreparer.ts')).toBe(252);
    registeredBudgets.delete('src/content/extractors/grokDocumentPreparer.ts');
    // One new preparation error key extends the generated catalog, not runtime source budgets.
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1371);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1370);
    expect(registeredBudgets.get('src/content/reader/sessionOperations.ts')).toBe(824);
    expect(registeredBudgets.get('src/content/reader/utils/markdownBuilder.ts')).toBe(297);
    registeredBudgets.set('src/content/reader/utils/markdownBuilder.ts', 288);
    registeredBudgets.set('src/content/reader/sessionOperations.ts', 819);
    expect(registeredBudgets.get('src/content/video/videoSessionExporter.ts')).toBe(275);
    registeredBudgets.set('src/content/video/videoSessionExporter.ts', 274);
    const v034ReleaseNoteChanges: Array<[string, number, number]> = [
      ['src/i18n/generated/schemaCore.generated.ts', 470, 477],
      ['src/i18n/generated/messages.generated.ts', 1363, 1370]
    ];
    for (const [file, before, after] of v034ReleaseNoteChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    const attachmentAndConnectionChanges: Array<[string, number | null, number]> = [
      ['src/shared/attachments/clipAttachmentMarkdown.ts', null, 270],
      ['src/shared/attachments/videoScreenshotAttachmentTemplates.ts', 523, 560],
      ['src/background/application/clipProcessor.ts', 636, 637],
      ['src/options/app/productionStitchActionGroups.ts', null, 252]
    ];
    for (const [file, before, after] of attachmentAndConnectionChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      if (before === null) registeredBudgets.delete(file);
      else registeredBudgets.set(file, before);
    }
    const requestAndIdentityChanges: Array<[string, number, number]> = [
      ['src/background/application/clipProcessor.ts', 626, 636],
      ['src/background/llm/classifier.ts', 262, 280],
      ['src/content/reader/sessionOperations.ts', 815, 819],
      ['src/content/video/sessionOperations.ts', 602, 603],
      ['src/content/video/videoSessionExporter.ts', 272, 274],
      ['src/i18n/generated/messages.generated.ts', 1362, 1363],
      ['src/infrastructure/restClient.ts', 266, 289]
    ];
    for (const [file, before, after] of requestAndIdentityChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    const attachmentRecoveryChanges: Array<[string, number, number]> = [
      ['src/background/application/clipProcessor.ts', 550, 626],
      ['src/content/reader/sessionOperations.ts', 759, 815],
      ['src/content/video/sessionOperations.ts', 547, 602],
      ['src/content/video/videoSessionExporter.ts', 259, 272],
      ['src/i18n/generated/messages.generated.ts', 1357, 1362]
    ];
    for (const [file, before, after] of attachmentRecoveryChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    const saveRecoveryChanges: Array<[string, number | null, number]> = [
      ['src/background/application/clipProcessor.ts', 500, 550],
      ['src/background/pipelines/clipPipeline.ts', 254, 270],
      ['src/content/reader/readerSessionDraftController.ts', 261, 275],
      ['src/content/reader/session.ts', 634, 648],
      ['src/content/reader/sessionDrafts.ts', 299, 304],
      ['src/content/reader/sessionOperations.ts', 659, 759],
      ['src/content/video/sessionOperations.ts', 442, 547],
      ['src/content/video/videoSessionDraftController.ts', 416, 417],
      ['src/content/video/videoSessionRuntime.ts', 563, 569],
      ['src/i18n/generated/messages.generated.ts', 1344, 1357],
      ['src/shared/analytics/analyticsTransport.ts', 265, 269],
      ['src/content/video/videoSessionExporter.ts', null, 259],
      ['src/content/video/sessionDrafts.ts', null, 253]
    ];
    for (const [file, before, after] of saveRecoveryChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      if (before === null) registeredBudgets.delete(file);
      else registeredBudgets.set(file, before);
    }
    expect(registeredBudgets.get('src/background/pipelines/clipPipeline.ts')).toBe(254);
    registeredBudgets.set('src/background/pipelines/clipPipeline.ts', 253);
    const firstVaultChanges: Array<[string, number | null, number]> = [
      ['src/i18n/generated/messages.generated.ts', 1343, 1344],
      ['src/onboarding/practiceCoach.ts', 291, 315],
      ['src/onboarding/practiceView.ts', null, 258],
      ['src/options/app/productionStitchRenderLifecycle.ts', 256, 257]
    ];
    for (const [file, before, after] of firstVaultChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      if (before === null) registeredBudgets.delete(file);
      else registeredBudgets.set(file, before);
    }
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1343);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1342);
    expect(registeredBudgets.get('src/options/app/productionStitchShellMount.ts')).toBe(277);
    registeredBudgets.set('src/options/app/productionStitchShellMount.ts', 267);
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1342);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1341);
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1341);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1336);
    const releaseNoteChanges: Array<[string, number, number]> = [
      ['src/i18n/generated/schemaCore.generated.ts', 465, 470],
      ['src/i18n/generated/messages.generated.ts', 1331, 1336]
    ];
    for (const [file, before, after] of releaseNoteChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    const tourChanges: Array<[string, number, number]> = [
      ['src/i18n/generated/messages.generated.ts', 1313, 1331],
      ['src/options/app/productionStitchShellMount.ts', 264, 267],
      ['src/options/app/productionStitchRenderLifecycle.ts', 254, 256]
    ];
    for (const [file, before, after] of tourChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1313);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1310);
    const aiConfigurationChanges: Array<[string, number, number]> = [
      ['src/i18n/generated/messages.generated.ts', 1281, 1310],
      ['src/background/services/optionsMutationCoordinator.ts', 360, 370],
      ['src/options/app/productionStitchShellMount.ts', 263, 264]
    ];
    for (const [file, before, after] of aiConfigurationChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1281);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1257);
    expect(registeredBudgets.get('src/options/app/productionStitchShellMount.ts')).toBe(263);
    registeredBudgets.set('src/options/app/productionStitchShellMount.ts', 254);
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1257);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1242);
    expect(registeredBudgets.get('src/onboarding/practiceCoach.ts')).toBe(291);
    registeredBudgets.set('src/onboarding/practiceCoach.ts', 276);
    expect(registeredBudgets.get('src/onboarding/practiceCoach.ts')).toBe(276);
    registeredBudgets.delete('src/onboarding/practiceCoach.ts');
    expect(registeredBudgets.get('src/i18n/generated/messages.generated.ts')).toBe(1242);
    registeredBudgets.set('src/i18n/generated/messages.generated.ts', 1214);
    expect(registeredBudgets.get('src/background/application/clipProcessor.ts')).toBe(500);
    registeredBudgets.set('src/background/application/clipProcessor.ts', 498);
    const learningChanges: Array<[string, number, number]> = [
      ['src/i18n/generated/messages.generated.ts', 1168, 1214],
      ['src/background/application/clipProcessor.ts', 470, 498]
    ];
    for (const [file, before, after] of learningChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    const runtimeRelease: Array<[string, number | null, number]> = [
      ['src/i18n/generated/messages.generated.ts', 1158, 1168],
      ['src/i18n/generated/schemaCore.generated.ts', 458, 465],
      ['src/content/reader/session.ts', 613, 634],
      ['src/content/shared/exportDestinationDom.ts', null, 257]
    ];
    expect(registeredBudgets.size).toBe(157);
    for (const [file, before, after] of runtimeRelease) {
      expect(registeredBudgets.get(file)).toBe(after);
      if (before === null) registeredBudgets.delete(file);
      else registeredBudgets.set(file, before);
    }
    const reviewedChanges: Array<[string, number, number]> = [
      ['src/i18n/generated/messages.generated.ts', 1144, 1158],
      ['src/i18n/generated/schemaCore.generated.ts', 445, 458],
      ['src/options/app/productionStitchRenderLifecycle.ts', 253, 254]
    ];
    for (const [file, before, after] of reviewedChanges) {
      expect(registeredBudgets.get(file)).toBe(after);
      registeredBudgets.set(file, before);
    }
    // Verify the reviewed recovery delta, then reconstruct the prior map so the
    // existing hash continues to protect every unrelated budget unchanged.
    const recovery: Array<[string, number | null, number]> = [
      ['src/background/listeners/sessionDraftMessages.ts', null, 260],
      ['src/background/services/notifications.ts', 451, 452],
      ['src/background/services/sessionDraftOwnerLivenessProbe.ts', null, 266],
      ['src/background/services/sessionDraftStore.ts', null, 274],
      ['src/background/services/sessionDraftStoreMutations.ts', null, 267],
      ['src/content/reader/readerSessionDraftController.ts', null, 261],
      ['src/content/reader/session.ts', 575, 613],
      ['src/content/reader/sessionOperations.ts', 643, 659],
      ['src/content/video/sessionOperations.ts', 433, 442],
      ['src/content/video/videoSessionDraftController.ts', 401, 416],
      ['src/content/video/videoSessionRuntime.ts', 531, 563],
      ['src/i18n/generated/messages.generated.ts', 1142, 1144],
      ['src/shared/sessionDrafts/index.ts', null, 251],
      ['src/shared/sessionDrafts/pageIdentity.ts', null, 251]
    ];
    expect(registeredBudgets.size).toBe(156);
    for (const [file, before, after] of recovery) {
      expect(registeredBudgets.get(file)).toBe(after);
      if (before === null) registeredBudgets.delete(file);
      else registeredBudgets.set(file, before);
    }
    expect(registeredBudgets.size).toBe(149);
    for (const [relativePath, budget] of Object.entries(TARGET_BUDGETS)) {
      expect(registeredBudgets.get(relativePath)).toBe(budget);
    }
    expect(registeredBudgets.has('src/shared/errors/analytics/analyticsConfig.template.ts')).toBe(
      false
    );

    const unchangedBudgetRows = [...registeredBudgets.entries()]
      .filter(([relativePath]) => !CHANGED_BUDGET_PATHS.has(relativePath))
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([relativePath, budget]) => `${relativePath}\t${String(budget)}\n`)
      .join('');
    expect(createHash('sha256').update(unchangedBudgetRows).digest('hex')).toBe(
      '2916a0253a323a71f2702e65cb86d6ed1e95cd5279eff128a83e0f06c00fcb67'
    );
  });

  it('removes retired UI budgets while preserving current hotspot registrations', () => {
    const source = readFileSync(toolPath, 'utf8');

    expect(source).toContain('src/i18n/generated/schemaCore.generated.ts');
    expect(source).toContain('src/content/reader/utils/markdownBuilder.ts');
    expect(source).toContain('src/options/app/productionStitchLocalization.ts');
    expect(source).not.toContain('src/ui/domains/privacy/');
    expect(source).not.toContain('src/ui/domains/reading/');
    expect(source).not.toContain('src/ui/domains/vault-router/');
    expect(source).not.toContain('src/ui/domains/video/');
    expect(source).toContain('src/content/video/videoScreenshotPreparationRequestStore.ts');
    expect(source).toContain('src/background/listeners/runtimeMessages.ts');
    expect(source).toContain('src/content/video/videoCaptureMutationTransaction.ts');
    expect(source).toContain('src/content/reader/ui/ReaderDialogPanel.ts');
    expect(source).toContain('src/content/video/ui/VideoDialogPanel.ts');
    expect(source).toContain('src/dev/contentOrchestratorHarness.ts');
  });

  it('fails when a newly discovered >250 LOC src file has no registered budget', () => {
    const root = createFixtureRepo({
      'src/newLargeFile.ts': createSourceWithLines(251)
    });
    const budgetPath = join(root, 'budgets.json');
    writeFileSync(budgetPath, '{}');

    try {
      expect(() =>
        execFileSync(process.execPath, [toolPath, '--root', root, '--budget-json', budgetPath], {
          encoding: 'utf8',
          stdio: 'pipe'
        })
      ).toThrow(/Missing line budgets.*src\/newLargeFile\.ts/s);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(Object.entries(TARGET_BUDGETS))(
    'checks the registered %s budget even when it is below hotspot discovery',
    (relativePath, budget) => {
      const root = createFixtureRepo({
        [relativePath]: createSourceWithLines(budget)
      });
      const budgetPath = writeBudgets(root, { [relativePath]: budget });

      try {
        expect(runTool(root, budgetPath)).toContain('exceeded=0');
        writeFileSync(join(root, relativePath), createSourceWithLines(budget + 1));
        expect(() => runTool(root, budgetPath)).toThrow(
          new RegExp(`${relativePath.replaceAll('/', '\\/')} exceeds hotspot line budget`)
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('fails when a registered budget points to a file that no longer exists', () => {
    const root = createFixtureRepo({
      'src/currentSmallFile.ts': createSourceWithLines(20)
    });
    const budgetPath = join(root, 'budgets.json');
    writeFileSync(
      budgetPath,
      JSON.stringify({
        'src/deletedLargeFile.ts': 300
      })
    );

    try {
      expect(() =>
        execFileSync(process.execPath, [toolPath, '--root', root, '--budget-json', budgetPath], {
          encoding: 'utf8',
          stdio: 'pipe'
        })
      ).toThrow(/Stale line budgets.*src\/deletedLargeFile\.ts/s);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('skips tracked src files deleted in the working tree before reading source', () => {
    const root = createFixtureRepo({
      'src/currentSmallFile.ts': createSourceWithLines(20),
      'src/pendingDelete.ts': createSourceWithLines(20)
    });
    const budgetPath = join(root, 'budgets.json');
    writeFileSync(budgetPath, '{}');
    rmSync(join(root, 'src/pendingDelete.ts'));

    try {
      const output = execFileSync(
        process.execPath,
        [toolPath, '--root', root, '--budget-json', budgetPath],
        {
          encoding: 'utf8',
          stdio: 'pipe'
        }
      );

      expect(output).toContain('dynamic hotspot coverage: sourceFiles=1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses a NUL-safe current regular-file inventory without following symlinks', () => {
    const root = createFixtureRepo({
      'src/ leading space.ts': 'export const leading = true;',
      'src/line\nbreak.ts': 'export const newline = true;'
    });
    const outsideTarget = join(root, 'outside-target.ts');
    writeFileSync(outsideTarget, createSourceWithLines(400));
    symlinkSync(outsideTarget, join(root, 'src/symlink.ts'));
    execFileSync('git', ['add', 'src/symlink.ts'], { cwd: root, stdio: 'ignore' });
    const budgetPath = writeBudgets(root, {});

    try {
      const output = runTool(root, budgetPath);
      expect(output).toContain('dynamic hotspot coverage: sourceFiles=2');
      expect(output).toContain('currentRegularFiles=2');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('searches every current regular src file for prettier-ignore bytes', () => {
    const root = createFixtureRepo({
      'src/currentSmallFile.ts': 'export const current = true;',
      'src/styles.css': '/* prettier-ignore */\n.rule { color: red; }'
    });
    const budgetPath = writeBudgets(root, {});

    try {
      expect(() => runTool(root, budgetPath)).toThrow(
        /prettier-ignore suppressions.*src\/styles\.css/s
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('includes untracked current src files in hotspot coverage truth', () => {
    const root = createFixtureRepo({
      'src/currentSmallFile.ts': createSourceWithLines(20)
    });
    const budgetPath = join(root, 'budgets.json');
    writeFileSync(join(root, 'src/generatedLargeFile.ts'), createSourceWithLines(251), 'utf8');
    writeFileSync(
      budgetPath,
      JSON.stringify({
        'src/generatedLargeFile.ts': 251
      })
    );

    try {
      const output = execFileSync(
        process.execPath,
        [toolPath, '--root', root, '--budget-json', budgetPath],
        {
          encoding: 'utf8',
          stdio: 'pipe'
        }
      );

      expect(output).toContain('src/generatedLargeFile.ts: lines=251');
      expect(output).toContain('dynamic hotspot coverage: sourceFiles=2');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('is import-safe and the checked-in tree has explicit zero violations', () => {
    const importOutput = execFileSync(
      process.execPath,
      ['--input-type=module', '--eval', `await import(${JSON.stringify(toolPath)});`],
      { encoding: 'utf8', stdio: 'pipe' }
    );
    expect(importOutput).toBe('');

    const output = execFileSync(process.execPath, [toolPath], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
    expect(output).toContain('violations: prettierIgnore=0, missing=0, stale=0, exceeded=0');
  });
});
