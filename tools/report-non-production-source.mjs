import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const PRODUCTION_GRAPH_PATH = 'build/reports/production-build-graph.json';
const UI_OWNERSHIP_MANIFEST_PATH = 'tools/ui-production-ownership.json';
const TEXT_EXTENSIONS = /\.(ts|tsx|js|mjs|cjs|json|html|css|md|yml|yaml)$/;
const AUDIT_CLASSIFICATION_METADATA_PATH = 'tools/report-non-production-source.mjs';
const TEST_OWNER_ROOTS = [
  'tests',
  'playwright.config.ts',
  'playwright.reader.config.ts',
  'playwright.bundled-chromium.config.ts'
];
const REQUIRED_VERIFICATION_SCRIPT_NAMES = new Set([
  'quality',
  'verify:preflight',
  'verify:preflight:full',
  'build',
  'build:firefox',
  'package',
  'package:firefox',
  'release',
  'test:ci',
  'verify:stitch-secondary'
]);
const DELETION_PROOF_KEYS = [
  'productionBuildGraph',
  'importGraph',
  'packageBuildScripts',
  'publicManifestAssets',
  'testsVisualBrowser',
  'requiredVerification'
];

const EXPLICIT_RETAIN_PATTERNS = [
  {
    pattern: 'src/content/video/session.ts',
    decision: 'retain-production-facade',
    owner: 'content video compatibility shell',
    deletionCondition:
      'delete only after public imports and tests migrate to runtime session owners'
  },
  {
    pattern: 'src/content/video/platforms/bilibiliPlatform.ts',
    decision: 'retain-production-facade',
    owner: 'video platform compatibility shell',
    deletionCondition: 'delete only after platform imports move to current video domain owner'
  }
];

const EXPLICIT_CLASSIFICATION_PATTERNS = [
  {
    pattern: 'src/components/trial-notice.ts',
    decision: 'retain-production-facade',
    owner: 'trial notice documented UI contract',
    deletionCondition:
      'delete only after trial notice docs and tests migrate to a current licensing/trial UI owner',
    requiredAction:
      'Retain the exact trial notice contract until an owner-approved trial UI migration or six-proof deletion is recorded.'
  },
  {
    pattern: 'src/background/sinks/obsidianRest.ts',
    decision: 'retain-production-facade',
    owner: 'background sink compatibility boundary',
    deletionCondition:
      'delete only after Obsidian sink imports move to the current writer/service owner'
  },
  {
    pattern: 'src/content/clipper/components/dialogTypes.ts',
    decision: 'retain-production-facade',
    owner: 'clipper dialog public type boundary',
    deletionCondition:
      'delete only after dialog contracts move to the current content runtime owner'
  },
  {
    pattern: 'src/content/clipper/shared/styleManager.ts',
    decision: 'retain-production-facade',
    owner: 'clipper inline style manager documented contract',
    deletionCondition:
      'delete only after clipper style injection docs and tests migrate to the current style sheet manager owner',
    requiredAction:
      'Retain the exact inline style manager contract until the clipper style injection owner migrates or retires it with six-proof deletion.'
  },
  {
    pattern: 'src/content/reader/{highlightController,sessionExportUtils,styles,types}.ts',
    decision: 'retain-production-facade',
    owner: 'reader runtime compatibility contract',
    deletionCondition:
      'delete only after reader runtime imports and tests move to the current reader domain owner'
  },
  {
    pattern: 'src/content/runtime/supportProgress.ts',
    decision: 'retain-production-facade',
    owner: 'content runtime support progress contract',
    deletionCondition:
      'delete only after support progress UI imports move to the current runtime surface owner'
  },
  {
    pattern: 'src/shared/capabilities/capabilityPolicy.ts',
    decision: 'retain-production-facade',
    owner: 'public restore capability policy contract',
    deletionCondition:
      'delete only after commercial boundary docs and retention policy owners remove the public capability port',
    requiredAction:
      'Retain the generic public capability policy contract until P03 retention selection records a replacement or six-proof deletion.'
  },
  {
    pattern: 'src/content/shared/markdown.ts',
    decision: 'retain-production-facade',
    owner: 'content markdown shared contract',
    deletionCondition:
      'delete only after markdown callers use current formatter/domain modules directly'
  },
  {
    pattern: 'src/content/ui/supportPrompt/types.ts',
    decision: 'retain-production-facade',
    owner: 'support prompt UI type boundary',
    deletionCondition: 'delete only after support prompt callers use the domain contract directly'
  },
  {
    pattern: 'src/content/video/platforms/bilibiliSelectionTypes.ts',
    decision: 'retain-production-facade',
    owner: 'Bilibili video platform type boundary',
    deletionCondition:
      'delete only after Bilibili selection callers move to current platform contracts'
  },
  {
    pattern: 'src/env.d.ts',
    decision: 'retain-production-facade',
    owner: 'TypeScript build and audit global declaration contract',
    deletionCondition:
      'delete only after build tooling, audit tooling, and inline CSS module declarations no longer require this global declaration file',
    requiredAction:
      'Retain the exact declaration contract until TypeScript build and audit owners remove every declaration dependency.'
  },
  {
    pattern: 'src/infrastructure/index.ts',
    decision: 'retain-production-facade',
    owner: 'infrastructure public barrel',
    deletionCondition:
      'delete only after public imports no longer require the infrastructure barrel shape'
  },
  {
    pattern: 'src/options/app/actions/*.ts',
    decision: 'retain-production-facade',
    owner: 'Options action public boundary',
    deletionCondition:
      'delete only after production Stitch action dispatch moves to focused action owners'
  },
  {
    pattern: 'src/options/app/buttonPressScrollGuard.ts',
    decision: 'retain-production-facade',
    owner: 'Options button action scroll guard owner',
    deletionCondition:
      'delete only after production Stitch shell no longer needs button action scroll preservation'
  },
  {
    pattern: 'src/options/app/changelogContent.ts',
    decision: 'retain-production-facade',
    owner: 'Options changelog content compatibility module',
    deletionCondition: 'delete only after changelog content is removed from Options public behavior'
  },
  {
    pattern: 'src/options/app/optionsShellState.ts',
    decision: 'retain-production-facade',
    owner: 'Options shell state compatibility module',
    deletionCondition:
      'delete only after production shell state is fully represented by split shell owners'
  },
  {
    pattern: 'src/options/components/controls/connectionTest.ts',
    decision: 'migrate-test-owner',
    owner: 'legacy Options connection test control retained by old section coverage',
    deletionCondition:
      'delete after connection test behavior is covered by production Stitch/storage tests'
  },
  {
    pattern: 'src/options/components/sectionRegistry.ts',
    decision: 'retain-production-facade',
    owner: 'legacy Options section registry compatibility boundary',
    deletionCondition:
      'delete after production Stitch schema registry fully replaces legacy section lookup'
  },
  {
    pattern: 'src/options/schema-runtime/index.ts',
    decision: 'retain-production-facade',
    owner: 'Options schema runtime public barrel',
    deletionCondition:
      'delete only after schema runtime imports move to concrete Stitch runtime modules'
  },
  {
    pattern: 'src/options/services/connectionTestRuntime.ts',
    decision: 'retain-production-facade',
    owner: 'Options connection test runtime contract',
    deletionCondition:
      'delete only after storage connection testing is owned by current production service modules'
  },
  {
    pattern: 'src/options/state/selectors.ts',
    decision: 'retain-production-facade',
    owner: 'Options state selector compatibility module',
    deletionCondition:
      'delete only after production Stitch state mapping no longer imports legacy selectors'
  },
  {
    pattern: 'src/options/stitch/runtime/actions.ts',
    decision: 'retain-production-facade',
    owner: 'Stitch runtime action id contract',
    deletionCondition:
      'delete only after Stitch runtime actions and theme action tests migrate to a current runtime action owner',
    requiredAction:
      'Retain the exact Stitch action id contract until the runtime action owner records a replacement or six-proof deletion.'
  },
  {
    pattern: 'src/options/stitch/styles/variants/stitch-secondary.css',
    decision: 'retain-production-facade',
    owner: 'Stitch Secondary static style asset contract',
    deletionCondition:
      'delete only after Options, onboarding, content runtime, and public harness style owners stop loading this asset',
    requiredAction:
      'Retain the exact Stitch Secondary style asset until every static and runtime loader is migrated or six-proof deletion is recorded.'
  },
  {
    pattern: 'src/options/stitch/state.ts',
    decision: 'retain-production-facade',
    owner: 'Stitch state public contract',
    deletionCondition:
      'delete only after production Stitch state moves to focused state owner modules'
  },
  {
    pattern: 'src/options/utils/index.ts',
    decision: 'retain-production-facade',
    owner: 'Options utilities public barrel',
    deletionCondition: 'delete only after public utility imports move to concrete modules'
  },
  {
    pattern: 'src/shared/i18n/textAdaptationTypes.ts',
    decision: 'retain-production-facade',
    owner: 'shared i18n text adaptation type contract',
    deletionCondition:
      'delete only after text adaptation exports move to current i18n schema/type owners'
  },
  {
    pattern: 'src/shared/interfaces/index.ts',
    decision: 'retain-production-facade',
    owner: 'shared interfaces public barrel',
    deletionCondition: 'delete only after public interface imports move to concrete interface files'
  },
  {
    pattern: 'src/shared/repositories/*.ts',
    decision: 'retain-production-facade',
    owner: 'shared repository public contract',
    deletionCondition:
      'delete only after repository imports move to concrete current repository contracts'
  },
  {
    pattern: 'src/shared/schemas/taxonomy.schema.ts',
    decision: 'retain-production-facade',
    owner: 'shared taxonomy schema contract',
    deletionCondition:
      'delete only after taxonomy schema is removed from public shared schema surface'
  },
  {
    pattern: 'src/shared/types/external.ts',
    decision: 'retain-production-facade',
    owner: 'shared external type contract',
    deletionCondition: 'delete only after external type exports move to current shared type owners'
  },
  {
    pattern: 'src/styles/firefox.css',
    decision: 'retain-production-facade',
    owner: 'Firefox style compatibility asset',
    deletionCondition:
      'delete only after Firefox build/public asset checks prove the style is unused'
  },
  {
    pattern: 'src/styles/clipper/highlight-themes.css',
    decision: 'retain-production-facade',
    owner: 'reader and video highlight theme build asset contract',
    deletionCondition:
      'delete only after reader/video highlight theme behavior and build copy steps migrate to a current style owner',
    requiredAction:
      'Retain the exact highlight theme asset until build and reader/video style owners record a replacement or six-proof deletion.'
  },
  {
    pattern: 'src/styles/design-tokens.css',
    decision: 'retain-production-facade',
    owner: 'design token source-of-truth asset',
    deletionCondition:
      'delete only after design token tooling, docs, tests, and build copy steps no longer require this CSS token source',
    requiredAction:
      'Retain the exact design token CSS source until design system owners record a replacement or six-proof deletion.'
  }
];

function createUiOwnershipClassificationPatterns(manifest) {
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    !['intermediate', 'final'].includes(manifest.closureState) ||
    !Array.isArray(manifest.rows)
  ) {
    throw new Error('UI ownership manifest has an invalid shape');
  }

  const seen = new Set();
  return manifest.rows.map((row) => {
    if (
      !row ||
      typeof row.path !== 'string' ||
      !/^src\/ui\/.+\.ts$/.test(row.path) ||
      /[*?\[\]{}]/.test(row.path) ||
      seen.has(row.path)
    ) {
      throw new Error(`UI ownership manifest row is not an exact unique path: ${row?.path}`);
    }
    if (
      !row.replacement ||
      typeof row.replacement.owner !== 'string' ||
      typeof row.replacement.milestone !== 'string'
    ) {
      throw new Error(`UI ownership manifest replacement is invalid: ${row.path}`);
    }
    seen.add(row.path);
    const isCurrentProduction =
      row.disposition === 'production-runtime' || row.disposition === 'production-compile';
    return {
      pattern: row.path,
      decision: 'retain-production-facade',
      owner: `UI ownership manifest: ${row.disposition}; owner ${row.replacement.owner}`,
      deletionCondition: isCurrentProduction
        ? 'not a deletion candidate while the ownership manifest records current production ownership'
        : `delete only after the ownership manifest reaches ${row.replacement.milestone} and removes this exact row`,
      requiredAction: isCurrentProduction
        ? 'Retain the exact current production owner recorded by the UI ownership manifest.'
        : `Follow the exact ${row.replacement.milestone} replacement recorded by the UI ownership manifest.`,
      source: 'ui-ownership-manifest'
    };
  });
}

function loadUiOwnershipClassificationPatterns(manifestPath = UI_OWNERSHIP_MANIFEST_PATH) {
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}; UI source classification fails closed.`);
  }
  return createUiOwnershipClassificationPatterns(JSON.parse(readFileSync(manifestPath, 'utf8')));
}

const EXPLICIT_DELETE_NOW_PATTERNS = [
  'src/options/widgets/UsageWidget.ts',
  'src/options/widgets/VaultRouterWidget.ts',
  'src/options/widgets/DomainMappingsWidget.ts',
  'src/options/widgets/FragmentSettingsWidget.ts',
  'src/options/widgets/PrivacyWidget.ts',
  'src/options/widgets/ReadingSettingsWidget.ts',
  'src/options/widgets/RestStorageWidget.ts',
  'src/options/widgets/TemplatesWidget.ts',
  'src/options/widgets/VideoSettingsWidget.ts',
  'src/options/widgets/index.ts',
  'src/options/components/controls/domainMappings.ts',
  'src/options/utils/defaults.ts'
];

async function walk(dir) {
  if (!existsSync(dir)) {
    return [];
  }
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

async function readTextFiles(roots) {
  const files = [];
  for (const root of roots) {
    const fullRoot = join(ROOT, root);
    if (!existsSync(fullRoot)) {
      continue;
    }
    const rootStat = await stat(fullRoot);
    const candidates = rootStat.isDirectory() ? await walk(fullRoot) : [fullRoot];
    for (const file of candidates) {
      if (!TEXT_EXTENSIONS.test(file)) {
        continue;
      }
      files.push({
        path: relative(ROOT, file),
        source: await readFile(file, 'utf8')
      });
    }
  }
  return files;
}

function patternToRegExp(pattern) {
  const braceGroups = [];
  const prepared = pattern
    .replace(/\{([^}]+)\}/g, (_, alternatives) => {
      const token = `__BRACE_GROUP_${braceGroups.length}__`;
      braceGroups.push(`(${alternatives.split(',').map(escapeRegExp).join('|')})`);
      return token;
    })
    .replaceAll('**', '__DOUBLE_STAR__')
    .replaceAll('*', '__STAR__');
  let escaped = prepared
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll('__DOUBLE_STAR__', '.*')
    .replaceAll('__STAR__', '[^/]*');
  for (const [index, group] of braceGroups.entries()) {
    escaped = escaped.replaceAll(`__BRACE_GROUP_${index}__`, group);
  }
  return new RegExp(`^${escaped}$`);
}

function escapeRegExp(value) {
  return value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function matchesPattern(file, pattern) {
  return patternToRegExp(pattern).test(file);
}

function matchesAnyPattern(file, patterns) {
  return patterns.some((pattern) =>
    typeof pattern === 'string'
      ? matchesPattern(file, pattern)
      : matchesPattern(file, pattern.pattern)
  );
}

function tokenForFile(file) {
  return file.replace(/\.(ts|tsx|js|mjs|cjs|css)$/, '');
}

function importTokenForFile(file) {
  const withoutExtension = tokenForFile(file);
  return [withoutExtension, withoutExtension.replace(/^src\//, ''), `@/${withoutExtension}`];
}

function collectTextOwners(files, targetFile) {
  const tokens = importTokenForFile(targetFile);
  return files
    .filter((file) => file.path !== targetFile)
    .filter((file) => tokens.some((token) => file.source.includes(token)))
    .map((file) => file.path)
    .sort();
}

function normalizePath(value) {
  return value.replaceAll('\\', '/');
}

function extractImportSpecifiers(source) {
  const specifiers = [];
  const importExportPattern =
    /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicImportPattern = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of source.matchAll(importExportPattern)) {
    specifiers.push(match[1]);
  }
  for (const match of source.matchAll(dynamicImportPattern)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function resolveAliasSpecifier(specifier) {
  const aliases = [
    ['@shared/', 'src/shared/'],
    ['@content/', 'src/content/'],
    ['@options/', 'src/options/'],
    ['@ui/', 'src/ui/'],
    ['@platform/', 'src/platform/'],
    ['@third-party/', 'src/third_party/'],
    ['@i18n/', 'src/i18n/']
  ];
  if (specifier === '@i18n') {
    return 'src/i18n/index';
  }
  for (const [prefix, replacement] of aliases) {
    if (specifier.startsWith(prefix)) {
      return `${replacement}${specifier.slice(prefix.length)}`;
    }
  }
  return null;
}

function stripImportQueryHash(specifier) {
  const queryIndex = specifier.indexOf('?');
  const hashIndex = specifier.indexOf('#');
  const suffixIndexCandidates = [queryIndex, hashIndex].filter((index) => index >= 0);
  if (suffixIndexCandidates.length === 0) {
    return specifier;
  }
  return specifier.slice(0, Math.min(...suffixIndexCandidates));
}

function resolveSourceImport(importerPath, specifier, sourceFileSet) {
  const normalizedSpecifier = stripImportQueryHash(specifier);
  const base = normalizedSpecifier.startsWith('.')
    ? normalizePath(join(dirname(importerPath), normalizedSpecifier))
    : resolveAliasSpecifier(normalizedSpecifier);
  if (!base) {
    return null;
  }
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.css`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
    `${base}/index.mjs`,
    `${base}/index.css`
  ].map(normalizePath);
  return candidates.find((candidate) => sourceFileSet.has(candidate)) ?? null;
}

function collectSourceImportGraph(files, sourceFiles) {
  const sourceFileSet = new Set(sourceFiles);
  const ownersByTarget = new Map();
  const targetsByOwner = new Map();
  const sourceTextFiles = files.filter((file) => sourceFileSet.has(file.path));
  for (const file of sourceTextFiles) {
    for (const specifier of extractImportSpecifiers(file.source)) {
      const target = resolveSourceImport(file.path, specifier, sourceFileSet);
      if (!target || target === file.path) {
        continue;
      }
      const owners = ownersByTarget.get(target) ?? new Set();
      owners.add(file.path);
      ownersByTarget.set(target, owners);
      const targets = targetsByOwner.get(file.path) ?? new Set();
      targets.add(target);
      targetsByOwner.set(file.path, targets);
    }
  }
  return {
    ownersByTarget: new Map(
      Array.from(ownersByTarget, ([target, owners]) => [target, Array.from(owners).sort()])
    ),
    targetsByOwner: new Map(
      Array.from(targetsByOwner, ([owner, targets]) => [owner, Array.from(targets).sort()])
    )
  };
}

function removeAuditClassificationMetadataOwner(owners) {
  return owners.filter((owner) => owner !== AUDIT_CLASSIFICATION_METADATA_PATH);
}

function parsePackageScripts() {
  if (!existsSync('package.json')) {
    return {};
  }
  const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
  return packageJson.scripts ?? {};
}

function collectRequiredVerificationOwners(targetFile, scripts) {
  const tokens = importTokenForFile(targetFile);
  return Object.entries(scripts)
    .filter(([name]) => REQUIRED_VERIFICATION_SCRIPT_NAMES.has(name))
    .filter(([, command]) => tokens.some((token) => String(command).includes(token)))
    .map(([name]) => `package.json#scripts.${name}`)
    .sort();
}

function ownerProofsFor(input) {
  const importOwners = retainedImportGraphReferences(input);
  if (input.ownerProofs) {
    return {
      ...input.ownerProofs,
      importGraph: importOwners.length ? 'owned' : input.ownerProofs.importGraph
    };
  }
  return {
    productionBuildGraph: input.productionBuildGraphOwners?.length ? 'owned' : 'empty',
    importGraph: importOwners.length ? 'owned' : 'empty',
    packageBuildScripts: input.scriptOwners?.length ? 'owned' : 'empty',
    publicManifestAssets: input.publicAssetOwners?.length ? 'owned' : 'empty',
    testsVisualBrowser: input.testOwners?.length ? 'owned' : 'empty',
    requiredVerification: input.requiredVerificationOwners?.length ? 'owned' : 'empty'
  };
}

function explicitRetainRule(file, patterns) {
  return patterns.find((pattern) =>
    typeof pattern === 'string'
      ? matchesPattern(file, pattern)
      : matchesPattern(file, pattern.pattern)
  );
}

function explicitClassificationRule(file, patterns) {
  return patterns.find((pattern) =>
    typeof pattern === 'string'
      ? matchesPattern(file, pattern)
      : matchesPattern(file, pattern.pattern)
  );
}

function isExactDeleteNowPattern(pattern) {
  return !/[*{}]/.test(pattern);
}

function explicitDeleteNowRule(file, patterns) {
  return patterns.find((pattern) => {
    const candidate = typeof pattern === 'string' ? pattern : pattern.pattern;
    return isExactDeleteNowPattern(candidate) && candidate === file;
  });
}

function hasOnlyTestOwners(input) {
  return (
    !input.productionBuildGraphOwners?.length &&
    !input.productionImportOwners?.length &&
    !(input.retainedSourceImportOwners?.length ?? 0) &&
    !(input.retainedSourceImportTargets?.length ?? 0) &&
    !input.scriptOwners?.length &&
    !input.publicAssetOwners?.length &&
    ((input.testOwners?.length ?? 0) > 0 || (input.requiredVerificationOwners?.length ?? 0) > 0)
  );
}

function hasScriptOwners(input) {
  return (input.scriptOwners?.length ?? 0) > 0 || (input.publicAssetOwners?.length ?? 0) > 0;
}

function retainedImportOwners(input) {
  return input.retainedSourceImportOwners ?? input.productionImportOwners ?? [];
}

function retainedImportGraphReferences(input) {
  return [...retainedImportOwners(input), ...(input.retainedSourceImportTargets ?? [])];
}

function classifySourceFile(input) {
  const proofs = ownerProofsFor(input);
  const deleteCandidate = Boolean(
    explicitDeleteNowRule(input.file, input.explicitDeleteNowPatterns ?? [])
  );
  const unknownProof = Object.values(proofs).some((value) => value === 'unknown');
  if (deleteCandidate && unknownProof) {
    return {
      ...input,
      ownerProofs: proofs,
      decision: 'stop-unknown',
      requiredAction: 'Classify ownership with all six owner proofs before delete-now.'
    };
  }

  if (
    (input.productionBuildGraphOwners?.length ?? 0) > 0 ||
    (input.productionImportOwners?.length ?? 0) > 0
  ) {
    return {
      ...input,
      ownerProofs: proofs,
      decision: 'retain-production',
      owner: 'production build/import graph',
      deletionCondition:
        'not a deletion candidate while production build or import ownership remains',
      requiredAction: 'Retain; source has production ownership.'
    };
  }

  const manifestRule = explicitClassificationRule(
    input.file,
    input.explicitClassificationPatterns ?? []
  );
  if (manifestRule && manifestRule.source === 'ui-ownership-manifest') {
    return {
      ...input,
      ownerProofs: proofs,
      decision: manifestRule.decision,
      owner: manifestRule.owner,
      deletionCondition: manifestRule.deletionCondition,
      requiredAction: manifestRule.requiredAction
    };
  }

  if (retainedImportGraphReferences(input).length > 0) {
    return {
      ...input,
      ownerProofs: proofs,
      decision: 'migrate-import-owner',
      owner: 'retained source import graph owner',
      deletionCondition:
        'delete only after retained source imports, re-exports, and dependencies are migrated',
      requiredAction:
        'Remove retained source import/re-export/dependency ownership before deletion.'
    };
  }

  const classificationRule = explicitClassificationRule(
    input.file,
    input.explicitClassificationPatterns ?? []
  );
  if (classificationRule) {
    return {
      ...input,
      ownerProofs: proofs,
      decision:
        typeof classificationRule === 'string'
          ? 'retain-production-facade'
          : classificationRule.decision,
      owner:
        typeof classificationRule === 'string'
          ? 'explicit classification rule'
          : classificationRule.owner,
      deletionCondition:
        typeof classificationRule === 'string'
          ? 'delete only after explicit classification owner is retired'
          : classificationRule.deletionCondition,
      requiredAction:
        typeof classificationRule === 'string'
          ? 'Retain documented compatibility shell or production contract.'
          : (classificationRule.requiredAction ??
            'Retain or migrate according to the documented owner and deletion condition.')
    };
  }

  const retainRule = explicitRetainRule(input.file, input.explicitRetainPatterns ?? []);
  if (retainRule) {
    return {
      ...input,
      ownerProofs: proofs,
      decision: typeof retainRule === 'string' ? 'retain-production-facade' : retainRule.decision,
      owner: typeof retainRule === 'string' ? 'explicit retain rule' : retainRule.owner,
      deletionCondition:
        typeof retainRule === 'string'
          ? 'remove after explicit retain owner is retired'
          : retainRule.deletionCondition,
      requiredAction: 'Retain documented compatibility shell or production contract.'
    };
  }

  if (hasOnlyTestOwners(input)) {
    return {
      ...input,
      ownerProofs: proofs,
      decision: 'migrate-test-owner',
      owner: 'test/visual/browser verification owner',
      deletionCondition:
        'delete only after behavior coverage moves to production owners or tests/fixtures',
      requiredAction:
        'Move behavior coverage to production owners or tests/fixtures before deletion.'
    };
  }

  if (hasScriptOwners(input)) {
    return {
      ...input,
      ownerProofs: proofs,
      decision: 'migrate-script-owner',
      owner: 'script/tool/public asset owner',
      deletionCondition: 'delete only after package/build/script/public ownership is removed',
      requiredAction: 'Remove package/build/public/script ownership before deletion.'
    };
  }

  if (deleteCandidate && Object.values(proofs).every((value) => value === 'empty')) {
    return {
      ...input,
      ownerProofs: proofs,
      decision: 'delete-now',
      owner: 'none; all six owner proofs are empty',
      deletionCondition: 'delete in the planned deletion milestone only',
      requiredAction: 'Delete only in the planned deletion milestone with this six-proof evidence.'
    };
  }

  return {
    ...input,
    ownerProofs: proofs,
    decision: 'stop-unknown',
    owner: 'unknown',
    deletionCondition: 'classification required before deletion or gate wiring',
    requiredAction: 'Classify ownership before deletion or gate wiring.'
  };
}

function formatOwnerList(owners) {
  return owners?.length ? owners.join('<br>') : 'none';
}

function importEvidence(row) {
  const productionImportOwners = row.productionImportOwners ?? [];
  const retainedSourceImportOwners = retainedImportOwners(row);
  return {
    generated: row.file.split('/').includes('generated'),
    productionImportOwners,
    retainedSourceImportOwners,
    nonProductionImportOwners: retainedSourceImportOwners.filter(
      (file) => !productionImportOwners.includes(file)
    ),
    retainedSourceImportTargets: row.retainedSourceImportTargets ?? []
  };
}

function migrationCounts(entries) {
  const generated = entries.filter((entry) => entry.generated).length;
  const outgoingOnly = entries.filter(
    (entry) => !entry.retainedSourceImportOwners.length && entry.retainedSourceImportTargets.length
  ).length;
  return { generated, other: entries.length - generated, outgoingOnly };
}

function formatNonProductionSourceReport(rows) {
  const lines = [
    '# Non-Production Source Ownership Report',
    '',
    '| File | Decision | Owner | Deletion condition | Production build owners | Generated directory | Production imports from callers | Other source callers | Imports/re-exports | Test owners | Script owners | Public/manifest owners | Required verification owners | Required action |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];

  for (const row of rows) {
    const evidence = importEvidence(row);
    lines.push(
      [
        `| \`${row.file}\``,
        row.decision,
        row.owner ?? 'n/a',
        row.deletionCondition ?? 'n/a',
        formatOwnerList(row.productionBuildGraphOwners),
        evidence.generated ? 'yes' : 'no',
        formatOwnerList(evidence.productionImportOwners),
        formatOwnerList(evidence.nonProductionImportOwners),
        formatOwnerList(evidence.retainedSourceImportTargets),
        formatOwnerList(row.testOwners),
        formatOwnerList(row.scriptOwners),
        formatOwnerList(row.publicAssetOwners),
        formatOwnerList(row.requiredVerificationOwners),
        `${row.requiredAction} |`
      ].join(' | ')
    );
  }

  const { decisionCounts: counts, migrationImportCounts: summary } = createNonProductionSourceSummary(rows);
  lines.push('', '## Import migration inventory', '',
    `- Generated directory: ${summary.generated}`,
    `- Outside generated directories: ${summary.other}`,
    `- Outgoing only in the source graph (both groups): ${summary.outgoingOnly}`
  );
  lines.push('', '## Decision Counts', '');
  for (const [decision, count] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`- ${decision}: ${count}`);
  }

  return `${lines.join('\n')}\n`;
}

function createNonProductionSourceSummary(rows) {
  const decisionCounts = rows.reduce((acc, row) => {
    acc[row.decision] = (acc[row.decision] ?? 0) + 1;
    return acc;
  }, {});
  const unsafeDeleteNow = rows
    .filter((row) => row.decision === 'delete-now')
    .flatMap((row) =>
      validateNonProductionSourceCheck([row]).violations.map((violation) => ({
        file: violation.file,
        reason: violation.reason
      }))
    );
  const migrateImportOwner = rows
    .filter((row) => row.decision === 'migrate-import-owner')
    .map((row) => ({
      file: row.file,
      productionBuildOwners: row.productionBuildGraphOwners ?? [],
      importOwners: retainedImportGraphReferences(row),
      ...importEvidence(row),
      testOwners: row.testOwners ?? [],
      scriptOwners: row.scriptOwners ?? [],
      publicAssetOwners: row.publicAssetOwners ?? [],
      requiredVerificationOwners: row.requiredVerificationOwners ?? [],
      requiredAction: row.requiredAction
    }));

  return {
    decisionCounts,
    unsafeDeleteNow,
    migrationImportCounts: migrationCounts(migrateImportOwner),
    migrateImportOwner
  };
}

function formatNonProductionSourceJson(rows) {
  return `${JSON.stringify(createNonProductionSourceSummary(rows), null, 2)}\n`;
}

function validateNonProductionSourceCheck(rows) {
  const violations = [];

  for (const row of rows) {
    if (row.decision === 'stop-unknown') {
      violations.push({
        file: row.file,
        reason: 'stop-unknown ownership classification must be resolved before hard gate pass'
      });
      continue;
    }

    if (row.decision !== 'delete-now') {
      continue;
    }

    const proofs = row.ownerProofs;
    if (!proofs || typeof proofs !== 'object') {
      violations.push({
        file: row.file,
        reason: 'delete-now row is missing structured six-proof owner evidence'
      });
      continue;
    }

    const proofViolations = DELETION_PROOF_KEYS.filter((key) => proofs[key] !== 'empty');
    if (proofViolations.length > 0) {
      violations.push({
        file: row.file,
        reason: `delete-now row has non-empty or malformed proof keys: ${proofViolations.join(', ')}`
      });
    }

    const importGraphOwners = retainedImportGraphReferences(row);
    if (importGraphOwners.length > 0) {
      violations.push({
        file: row.file,
        reason: 'delete-now row still has retained source import/re-export/dependency ownership'
      });
    }
  }

  return {
    ok: violations.length === 0,
    violations
  };
}

function validateNonProductionSourceThresholds(rows, limits) {
  const decisionCounts = createNonProductionSourceSummary(rows).decisionCounts;
  const violations = [];
  if (
    typeof limits.maxMigrateImportOwner === 'number' &&
    (decisionCounts['migrate-import-owner'] ?? 0) > limits.maxMigrateImportOwner
  ) {
    violations.push({
      metric: 'migrate-import-owner',
      actual: decisionCounts['migrate-import-owner'] ?? 0,
      max: limits.maxMigrateImportOwner
    });
  }

  return {
    ok: violations.length === 0,
    violations
  };
}

async function listSourceFiles() {
  const files = await walk(join(ROOT, 'src'));
  return files
    .map((file) => relative(ROOT, file))
    .filter((file) => /\.(ts|tsx|js|mjs|css)$/.test(file))
    .sort();
}

function loadProductionGraph(path = PRODUCTION_GRAPH_PATH) {
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${path}; run npm run audit:production-build-graph:report before non-production source audit.`
    );
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

async function buildNonProductionSourceRows() {
  const graph = loadProductionGraph();
  const scripts = parsePackageScripts();
  const sourceFiles = await listSourceFiles();
  const srcTextFiles = await readTextFiles(['src']);
  const testTextFiles = await readTextFiles(TEST_OWNER_ROOTS);
  const scriptTextFiles = await readTextFiles(['package.json', 'scripts', 'tools', '.github']);
  const publicTextFiles = await readTextFiles(['public']);
  const productionSources = new Set(Object.keys(graph.reachableSources ?? {}));
  const sourceImportGraph = collectSourceImportGraph(srcTextFiles, sourceFiles);
  const uiOwnershipPatterns = loadUiOwnershipClassificationPatterns();

  return sourceFiles.map((file) => {
    const retainedSourceImportOwners = sourceImportGraph.ownersByTarget.get(file) ?? [];
    const retainedSourceImportTargets = sourceImportGraph.targetsByOwner.get(file) ?? [];
    const productionImportOwners = retainedSourceImportOwners.filter((owner) =>
      productionSources.has(owner)
    );
    const row = {
      file,
      productionBuildGraphOwners: graph.reachableSources?.[file]?.entrypointOwners ?? [],
      productionImportOwners,
      retainedSourceImportOwners,
      retainedSourceImportTargets,
      testOwners: collectTextOwners(testTextFiles, file),
      scriptOwners: removeAuditClassificationMetadataOwner(
        collectTextOwners(scriptTextFiles, file)
      ),
      publicAssetOwners: collectTextOwners(publicTextFiles, file),
      requiredVerificationOwners: collectRequiredVerificationOwners(file, scripts),
      explicitRetainPatterns: EXPLICIT_RETAIN_PATTERNS,
      explicitClassificationPatterns: [...EXPLICIT_CLASSIFICATION_PATTERNS, ...uiOwnershipPatterns],
      explicitDeleteNowPatterns: EXPLICIT_DELETE_NOW_PATTERNS
    };
    return classifySourceFile(row);
  });
}

function parseArgs(argv) {
  const options = {
    checkMode: false,
    format: 'markdown',
    output: null,
    maxMigrateImportOwner: undefined
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') {
      options.checkMode = true;
      continue;
    }
    if (arg === '--format') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--format requires a value');
      }
      options.format = value;
      index += 1;
      continue;
    }
    if (arg === '--output') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--output requires a value');
      }
      options.output = value;
      index += 1;
      continue;
    }
    if (arg === '--max-migrate-import-owner') {
      const rawValue = argv[index + 1];
      if (!rawValue || rawValue.startsWith('--')) {
        throw new Error('--max-migrate-import-owner requires a value');
      }
      const value = Number(rawValue);
      if (!Number.isInteger(value) || value < 0) {
        throw new Error('--max-migrate-import-owner must be a non-negative integer');
      }
      options.maxMigrateImportOwner = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (!['markdown', 'json'].includes(options.format)) {
    throw new Error(`Unsupported --format ${options.format}; expected markdown or json`);
  }

  return options;
}

function evaluateNonProductionSourceGates(rows, options) {
  const violations = [];

  if (options.checkMode) {
    const result = validateNonProductionSourceCheck(rows);
    violations.push(
      ...result.violations.map((violation) => ({
        kind: 'check',
        ...violation
      }))
    );
  }

  if (typeof options.maxMigrateImportOwner === 'number') {
    const result = validateNonProductionSourceThresholds(rows, {
      maxMigrateImportOwner: options.maxMigrateImportOwner
    });
    violations.push(
      ...result.violations.map((violation) => ({
        kind: 'threshold',
        ...violation
      }))
    );
  }

  return {
    ok: violations.length === 0,
    violations
  };
}

function writeOutput(output, outputPath) {
  if (!outputPath) {
    process.stdout.write(output);
    return;
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, output);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const rows = await buildNonProductionSourceRows();
  writeOutput(
    options.format === 'json'
      ? formatNonProductionSourceJson(rows)
      : formatNonProductionSourceReport(rows),
    options.output
  );

  if (options.checkMode || typeof options.maxMigrateImportOwner === 'number') {
    const result = evaluateNonProductionSourceGates(rows, options);
    if (!result.ok) {
      const checkViolations = result.violations.filter((violation) => violation.kind === 'check');
      const thresholdViolations = result.violations.filter(
        (violation) => violation.kind === 'threshold'
      );
      if (checkViolations.length > 0) {
        console.error(
          `non-production source check failed with ${checkViolations.length} hard safety violation(s)`
        );
      }
      for (const violation of checkViolations) {
        console.error(`- ${violation.file}: ${violation.reason}`);
      }
      if (thresholdViolations.length > 0) {
        console.error(
          `non-production source threshold check failed with ${thresholdViolations.length} violation(s)`
        );
      }
      for (const violation of thresholdViolations) {
        console.error(`- ${violation.metric}: ${violation.actual} > ${violation.max}`);
      }
      process.exit(1);
    }

    if (options.checkMode) {
      console.error('non-production source check passed hard safety gates');
    }
    if (typeof options.maxMigrateImportOwner === 'number') {
      console.error('non-production source threshold check passed');
    }
    return;
  }

  if (options.format === 'json') {
    return;
  }

  const blocking = rows.filter((row) =>
    ['stop-unknown', 'migrate-test-owner', 'migrate-script-owner', 'delete-now'].includes(
      row.decision
    )
  );
  if (blocking.length > 0) {
    console.error(
      `non-production source audit has ${blocking.length} completion-blocking rows; resolve each exact path before claiming completion`
    );
    process.exit(1);
  }
}

export {
  classifySourceFile,
  createNonProductionSourceSummary,
  collectSourceImportGraph,
  formatNonProductionSourceJson,
  formatNonProductionSourceReport,
  validateNonProductionSourceCheck,
  validateNonProductionSourceThresholds,
  evaluateNonProductionSourceGates,
  buildNonProductionSourceRows,
  createUiOwnershipClassificationPatterns,
  TEST_OWNER_ROOTS,
  loadUiOwnershipClassificationPatterns,
  parseArgs,
  resolveSourceImport,
  stripImportQueryHash
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
