import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { auditRuntimeRegistryBuildOutput } from '../scripts/utils/runtimeRegistryBuildOutput.mjs';

const ROOT = process.cwd();
const DIST_DIR = join(ROOT, 'build', 'dist');
const CHUNKS_DIR = join(DIST_DIR, 'chunks');
const ENTRY_FILES = [
  join(DIST_DIR, 'content', 'index.js'),
  join(DIST_DIR, 'content', 'runtime.js'),
  join(DIST_DIR, 'options', 'index.js'),
  join(DIST_DIR, 'onboarding', 'index.js')
];
const ENTRY_BUDGETS = new Map([
  [join(DIST_DIR, 'content', 'index.js'), { hardStop: 1 * 1024 }],
  // 2026-09-11: explicit invalidation shutdown adds ~2 KB of dev entry code.
  // Keep it in the runtime owner rather than adding another import/async seam.
  // A 60 KiB warning and 64 KiB stop preserve a bounded review signal.
  [
    join(DIST_DIR, 'content', 'runtime.js'),
    {
      warningTarget: 60 * 1024,
      hardStop: 64 * 1024
    }
  ],
  [join(DIST_DIR, 'options', 'index.js'), { hardStop: 12 * 1024 }],
  // 2026-06-16 P15 keeps onboarding on the current observed warning target
  // while restoring a small hard-stop margin so verify:preflight can warn at
  // the accepted baseline instead of pinning the build to an exact-edge
  // zero-headroom value.
  [
    join(DIST_DIR, 'onboarding', 'index.js'),
    {
      warningTarget: 17377,
      hardStop: 17633
    }
  ]
]);
// 2026-06-09: Video screenshot preparation now loads as an explicit lazy chunk.
// esbuild also extracts the tiny shared screenshot-intent bridge used by both the
// session runtime and screenshot queue. Keep size budgets strict while allowing
// the two intentional chunks created by that split.
// 2026-06-20 onboarding closeout: the first-run page now lazy-loads its
// bootstrap/controller and keeps terms/privacy/support resources in a focused
// bootstrap chunk. The retained dev graph has four additional intentional
// chunks after removing the erroneous Options/Stitch modal dependency chain.
const CHUNK_COUNT_BUDGET = {
  warningTarget: 118,
  hardStop: 122
};
// v0.3.0 keeps the Options control and release-note changes in their existing owner.
// The dev chunk is 320.1 KiB; retain modest headroom without an artificial split.
const MAX_SINGLE_CHUNK_SIZE = 328 * 1024;
// Shared #1 carries the cross-entry options/repository schema. The first budget
// includes the video control-bar persisted preference contract.
// 2026-06-11: Reader terminal draft finalization now fail-closes export/cancel and
// shares the session mutation contract with video. Keep chunk count strict while
// allowing the reader shared chunk created by that production behavior.
// 2026-06-16: P15 accepts the combined i18n hardcoded governance integration
// dev-build top shared chunks and Russian locale chunk as current truth after
// reproducing the same budget drift on the pre-import-boundary integration
// head. Keep single chunk, YAML, and chunk-count gates unchanged.
const SHARED_CHUNK_BUDGETS = [213 * 1024, 136 * 1024, 133 * 1024];
// 2026-06-20: release schema text now includes the full first-run terms and
// privacy policy resource surface. Russian remains the largest schema locale
// chunk after the onboarding modal import graph was corrected.
const MAX_LOCALE_CHUNK_SIZE = 68 * 1024;
const LOCALE_CHUNK_PATTERN =
  /^(?:en|zh-CN|zh-TW|ja|ko|fr|de|ru|it|es-ES|es-419|pt-BR)(?:\.generated)?-/;
const YAML_CONFIG_CHUNK_PATTERN = /^yaml-config-/;
const YAML_CONFIG_CHUNK_BUDGET = 70 * 1024;

function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatBytes(bytes) {
  return `${bytes} B`;
}

function formatEntryBudgetDetails(observed, budget) {
  if (budget.warningTarget !== undefined) {
    return `${formatSize(observed)} (${formatBytes(observed)}; warning target ${formatBytes(
      budget.warningTarget
    )}; hard stop ${formatBytes(budget.hardStop)})`;
  }
  return `${formatSize(observed)}`;
}

function evaluateByteBudget({ label, observed, budget, warnings, findings }) {
  if (budget.warningTarget !== undefined && observed > budget.warningTarget) {
    warnings.push(
      `${label} is above warning target: ${formatBytes(observed)} > ${formatBytes(
        budget.warningTarget
      )} (hard stop ${formatBytes(budget.hardStop)})`
    );
  }
  if (observed > budget.hardStop) {
    findings.push(
      `${label} exceeds hard stop: ${formatBytes(observed)} > ${formatBytes(budget.hardStop)}`
    );
  }
}

function evaluateCountBudget({ observed, budget, warnings, findings }) {
  if (observed > budget.warningTarget) {
    warnings.push(
      `chunk count is above warning target: ${observed} > ${budget.warningTarget} (hard stop ${budget.hardStop})`
    );
  }
  if (observed > budget.hardStop) {
    findings.push(`chunk count exceeds hard stop: ${observed} > ${budget.hardStop}`);
  }
}

if (!existsSync(DIST_DIR)) {
  console.error('build/dist does not exist. Run `npm run build:dev` or `npm run build` first.');
  process.exit(1);
}

for (const entry of ENTRY_FILES) {
  if (!existsSync(entry)) {
    console.error(`Missing built entry: ${entry}`);
    process.exit(1);
  }
}

if (!existsSync(CHUNKS_DIR)) {
  console.error('No chunks directory found. UI splitting is not active.');
  process.exit(1);
}

const chunkFiles = readdirSync(CHUNKS_DIR).filter((file) => file.endsWith('.js'));
if (chunkFiles.length === 0) {
  console.error('No JS chunks found in build/dist/chunks. UI splitting is not active.');
  process.exit(1);
}

const chunkStats = chunkFiles.map((chunkFile) => {
  const size = statSync(join(CHUNKS_DIR, chunkFile)).size;
  return {
    file: chunkFile,
    size,
    isLocale: LOCALE_CHUNK_PATTERN.test(chunkFile),
    isShared: chunkFile.startsWith('chunk-')
  };
});

// Measure the installed JS, not a second build. Each entry pays for a shared
// chunk once. Only top-level imports and re-exports are eager dependencies.
function reportStaticLoads() {
  const entries = [
    ...ENTRY_FILES.slice(1),
    ...['background/index.js', 'offscreen/local-vault.js', 'local-vault-permission.js']
      .map((name) => join(DIST_DIR, name))
      .filter((file) => existsSync(file))
  ];
  const files = new Set([...entries, ...chunkStats.map(({ file }) => join(CHUNKS_DIR, file))]);
  const modules = new Map();
  function readModule(file) {
    if (modules.has(file)) return modules.get(file);
    const bytes = readFileSync(file);
    const source = ts.createSourceFile(file, bytes.toString('utf8'), ts.ScriptTarget.Latest);
    const imports = [];
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (specifier && ts.isStringLiteral(specifier)) {
        imports.push(resolve(dirname(file), specifier.text));
      }
    }
    const result = { bytes: bytes.length, imports };
    modules.set(file, result);
    return result;
  }

  console.log('Static JS per entry (raw bytes, excluding dynamic imports):');
  for (const entry of entries) {
    const pending = [entry];
    const seen = new Set();
    let total = 0;
    let missing = false;
    while (pending.length) {
      const file = pending.pop();
      if (seen.has(file)) continue;
      if (!files.has(file)) {
        missing = true;
        break;
      }
      seen.add(file);
      const { bytes, imports } = readModule(file);
      total += bytes;
      pending.push(...imports);
    }
    const measurement = missing ? 'unavailable (unresolved static import)' : `${total} B (${seen.size} ${seen.size === 1 ? 'file' : 'files'})`;
    console.log(`- ${relative(DIST_DIR, entry)}: ${measurement}`);
  }
}

console.log('Build splitting report (including AI parser lazy-boundary contract)');
const findings = auditRuntimeRegistryBuildOutput(CHUNKS_DIR);
const warnings = [];
for (const entry of ENTRY_FILES) {
  const stats = statSync(entry);
  const budget = ENTRY_BUDGETS.get(entry);
  console.log(
    `- ${entry.replace(`${ROOT}/`, '')}: ${formatEntryBudgetDetails(stats.size, budget)}`
  );
  evaluateByteBudget({
    label: entry.replace(`${ROOT}/`, ''),
    observed: stats.size,
    budget,
    warnings,
    findings
  });
}
console.log(
  `- chunks: ${chunkFiles.length} (warning target ${CHUNK_COUNT_BUDGET.warningTarget}; hard stop ${CHUNK_COUNT_BUDGET.hardStop})`
);
evaluateCountBudget({
  observed: chunkFiles.length,
  budget: CHUNK_COUNT_BUDGET,
  warnings,
  findings
});
for (const chunk of chunkStats) {
  console.log(`  - chunks/${chunk.file}: ${formatSize(chunk.size)}`);
  if (chunk.size > MAX_SINGLE_CHUNK_SIZE) {
    findings.push(
      `chunks/${chunk.file} exceeds max chunk budget: ${formatSize(chunk.size)} > ${formatSize(
        MAX_SINGLE_CHUNK_SIZE
      )}`
    );
  }
  if (chunk.isLocale && chunk.size > MAX_LOCALE_CHUNK_SIZE) {
    findings.push(
      `chunks/${chunk.file} exceeds locale chunk budget: ${formatSize(chunk.size)} > ${formatSize(
        MAX_LOCALE_CHUNK_SIZE
      )}`
    );
  }
  if (YAML_CONFIG_CHUNK_PATTERN.test(chunk.file) && chunk.size > YAML_CONFIG_CHUNK_BUDGET) {
    findings.push(
      `chunks/${chunk.file} exceeds yaml-config budget: ${formatSize(chunk.size)} > ${formatSize(
        YAML_CONFIG_CHUNK_BUDGET
      )}`
    );
  }
}

const sharedChunks = chunkStats
  .filter((chunk) => chunk.isShared && !chunk.isLocale)
  .sort((a, b) => b.size - a.size);

sharedChunks.slice(0, 3).forEach((chunk, index) => {
  const budget = SHARED_CHUNK_BUDGETS[index];
  if (budget !== undefined && chunk.size > budget) {
    findings.push(
      `chunks/${chunk.file} exceeds shared #${index + 1} budget: ${formatSize(chunk.size)} > ${formatSize(
        budget
      )}`
    );
  }
});

if (sharedChunks.length < 3) {
  findings.push('expected at least three shared chunks to validate shared chunk budgets.');
}

reportStaticLoads();

if (warnings.length > 0) {
  console.error('\nBuild budget warnings:');
  warnings.forEach((warning) => console.error(`- ${warning}`));
}

if (findings.length > 0) {
  console.error('\nBuild budget check failed:');
  findings.forEach((finding) => console.error(`- ${finding}`));
  process.exit(1);
}
