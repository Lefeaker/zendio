import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GITHUB_ACTION_PINS } from '../scripts/config/githubActionPins.mjs';
import { RELEASE_REQUIRED_CI_JOBS } from '../scripts/config/releaseRequiredCiJobs.mjs';
import { createPreflightTaskGraph } from '../scripts/verify-preflight.mjs';
import { checkFirefoxAmoReleaseWorkflowContract } from './report-firefox-amo-release-workflow.mjs';
import {
  EXPECTED_ACTION_INVENTORY,
  scanGitHubActionsSupplyChain
} from './report-github-actions-supply-chain.mjs';
import { assertEqual } from './ciWorkflowContract/model.mjs';
import { parseCiWorkflowJobs, parseCompositeSteps } from './ciWorkflowContract/yamlSubset.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WORKFLOW_PATH = resolve(ROOT, '.github/workflows/ci.yml');
const FIREFOX_RELEASE_WORKFLOW_PATH = resolve(ROOT, '.github/workflows/release-firefox-amo.yml');
const NODE_ACTION_PATH = resolve(ROOT, '.github/actions/setup-node-deps/action.yml');
const PLAYWRIGHT_ACTION_PATH = resolve(ROOT, '.github/actions/setup-playwright/action.yml');
const PACKAGE_JSON_PATH = resolve(ROOT, 'package.json');
const QUALITY_CHECK_PATH = resolve(ROOT, 'scripts/quality-check.mjs');
const PIN_BY_ACTION = new Map(GITHUB_ACTION_PINS.map((pin) => [pin.action, pin]));

function pinnedUse(action, includeComment = false) {
  const pin = PIN_BY_ACTION.get(action);
  if (!pin) throw new Error(`Missing GitHub Action pin: ${action}`);
  const reference = `${pin.action}@${pin.commit}`;
  return includeComment ? `${reference} # ${pin.alias}` : reference;
}

const CHECKOUT_USE_WITH_COMMENT = pinnedUse('actions/checkout', true);
const SETUP_NODE_USE_WITH_COMMENT = pinnedUse('actions/setup-node', true);
const COMMENT_USE_WITH_COMMENT = pinnedUse('actions/github-script', true);
const UPLOAD_ARTIFACT_USE_WITH_COMMENT = pinnedUse('actions/upload-artifact', true);

const JOB_ORDER = [
  'static-preflight',
  'static-release-surface',
  'static-generated-artifacts',
  'static-style-and-locale',
  'static-reporting-audits',
  'coverage',
  'visual',
  'e2e-vitest',
  'browser-yaml',
  'browser-reader-panel',
  'browser-smoke',
  'browser-video',
  'browser-firefox',
  'browser-state',
  'browser-architecture',
  'package'
];

const JOB_POLICY = Object.freeze({
  'static-preflight': ['static-preflight-v1', '60'],
  'static-release-surface': ['generic-v1', '30'],
  'static-generated-artifacts': ['generic-v1', '30'],
  'static-style-and-locale': ['generic-v1', '30'],
  'static-reporting-audits': ['generic-v1', '30'],
  coverage: ['generic-v1', '30'],
  visual: ['browser-v1', '60'],
  'e2e-vitest': ['generic-v1', '30'],
  'browser-yaml': ['browser-v1', '60'],
  'browser-reader-panel': ['browser-v1', '60'],
  'browser-smoke': ['browser-v1', '60'],
  'browser-video': ['browser-v1', '60'],
  'browser-firefox': ['browser-v1', '60'],
  'browser-state': ['browser-v1', '60'],
  'browser-architecture': ['browser-v1', '60'],
  package: ['package-extension-v1', '35']
});

const usesRecoveryShards = (id) => id === 'browser-smoke' || id === 'browser-state';

const G00_BROWSER_JOB_CONTRACTS = Object.freeze({
  'browser-state': {
    displayName: 'Browser state flow (${{ matrix.shard }})',
    command:
      'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:state'
  },
  'browser-architecture': {
    displayName: 'Browser architecture flow',
    command:
      'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:architecture'
  }
});

const G01_STATIC_PREFLIGHT_SUFFIX = Object.freeze([
  {
    name: 'Verify UI production ownership',
    run: 'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:ui-production-ownership:check'
  },
  {
    name: 'Build production bundle for CSS ownership',
    run: 'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast'
  },
  {
    name: 'Verify built chunk contracts',
    run: 'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:build:report'
  },
  {
    name: 'Verify content CSS packs',
    run: 'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:content-css-packs:check'
  },
  {
    name: 'Verify design token alignment',
    run: 'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:design-tokens:check'
  },
  {
    name: 'Verify active document governance',
    run: 'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:active-documents:check'
  }
]);

const G02_STATIC_PREFLIGHT_SUFFIX = Object.freeze({
  name: 'Verify immutable GitHub Actions supply chain',
  run: 'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:github-actions-supply-chain:check'
});

const G01_CSS_SELECTOR_RUN =
  'node scripts/run-bounded-command.mjs --profile css-selector-v1 -- "src/options/**/*.css" "src/onboarding/**/*.css" "src/ui/**/*.css"';

const EXPECTED_RUNS = Object.freeze({
  'static-preflight': [
    'node scripts/run-bounded-command.mjs --profile npm-script-quick-v1 -- audit:ci-workflow:check',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:test-suite-ownership:check',
    'node scripts/verify-preflight.mjs',
    ...G01_STATIC_PREFLIGHT_SUFFIX.map(({ run }) => run),
    G02_STATIC_PREFLIGHT_SUFFIX.run
  ],
  'static-release-surface': [
    'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:release-surface:report',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:build-graph:report',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:non-production-source:check',
    'node scripts/run-bounded-command.mjs --profile node-script-standard-v1 -- tools/report-dependency-cruiser-coverage.mjs'
  ],
  'static-generated-artifacts': [
    'node scripts/run-bounded-command.mjs --profile generated-artifact-check-v1 -- locales',
    'node scripts/run-bounded-command.mjs --profile generated-artifact-check-v1 -- manifests'
  ],
  'static-style-and-locale': [
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:locales:report',
    'node scripts/run-bounded-command.mjs --profile npm-script-quick-v1 -- report:options-legacy',
    G01_CSS_SELECTOR_RUN,
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- lint:hardcoded',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- lint:warnings-guard',
    'node scripts/run-bounded-command.mjs --profile npm-script-quick-v1 -- lint:type-any:ratchet'
  ],
  'static-reporting-audits': [
    'node scripts/run-bounded-command.mjs --profile dependency-cruiser-v1',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:platform-services:report',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:design-tokens:report',
    'node scripts/run-bounded-command.mjs --profile node-script-standard-v1 -- tools/summarize-architecture-reports.mjs ${{ steps.boundaries.outcome }} ${{ steps.platform.outcome }} ${{ steps.tokens.outcome }} >> "$GITHUB_STEP_SUMMARY"'
  ],
  coverage: [
    'node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts --coverage',
    'node scripts/run-bounded-command.mjs --profile coverage-summary-v1'
  ],
  visual: [
    'node scripts/run-bounded-command.mjs --profile playwright-v1 -- test --config=playwright.visual-ci.config.ts --project=${{ matrix.project }}'
  ],
  'e2e-vitest': [
    'node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.e2e.config.ts'
  ],
  'browser-yaml': [
    'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser'
  ],
  'browser-reader-panel': [
    'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:reader-panel'
  ],
  'browser-smoke': [
    'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:smoke',
    'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast',
    'node scripts/run-bounded-command.mjs --profile playwright-v1 -- test --config=tests/e2e/performance/installedRecovery.config.ts'
  ],
  'browser-video': [
    'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:video'
  ],
  'browser-firefox': [
    'node scripts/run-bounded-command.mjs --profile playwright-host-deps-platform-v1 -- firefox-with-host-deps',
    'node scripts/run-bounded-command.mjs --profile playwright-browser-install-v1 -- firefox-with-host-deps',
    'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:firefox',
    'node scripts/run-bounded-command.mjs --profile isolated-build-v1 -- --run-isolated-build --config-mode standalone-synthetic --browser firefox --dist-dir "${{ steps.node.outputs.attempt-root }}/build/dist-firefox" --temp-dir "${{ steps.node.outputs.attempt-root }}/build/tmp-firefox"',
    'node scripts/run-bounded-command.mjs --profile firefox-geckodriver-provision-v1 -- --output-dir "${{ steps.node.outputs.attempt-root }}/geckodriver"',
    'node scripts/run-bounded-command.mjs --profile firefox-prepare-v1 -- --config-mode standalone-synthetic --transport-mode local-private-v1 --attempt-root "${{ steps.node.outputs.attempt-root }}" --dist-dir "${{ steps.node.outputs.attempt-root }}/build/dist-firefox" --release-dir "${{ steps.node.outputs.attempt-root }}/release" --result-json "${{ steps.node.outputs.attempt-root }}/firefox-result.json"',
    'node scripts/run-bounded-command.mjs --profile firefox-verify-v1 -- --manifest "${{ steps.node.outputs.attempt-root }}/release/manifest.json" --transport-mode local-private-v1',
    'node scripts/run-bounded-command.mjs --profile firefox-smoke-v1 -- --manifest "${{ steps.node.outputs.attempt-root }}/release/manifest.json" --transport-mode local-private-v1 --result-json "${{ steps.node.outputs.attempt-root }}/firefox-smoke-result.json"'
  ],
  'browser-state': [G00_BROWSER_JOB_CONTRACTS['browser-state'].command],
  'browser-architecture': [G00_BROWSER_JOB_CONTRACTS['browser-architecture'].command],
  package: [
    'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast',
    'node scripts/run-bounded-command.mjs --profile npm-script-quick-v1 -- validate:i18n:budgets',
    'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- layout:report',
    'node scripts/run-bounded-command.mjs --profile npm-script-quick-v1 -- report:layout',
    'node scripts/run-bounded-command.mjs --profile npm-script-quick-v1 -- report:release-summary',
    'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- package:ci'
  ]
});

function readRequired(path) {
  if (!existsSync(path)) throw new Error(`Required CI contract file is missing: ${path}`);
  return readFileSync(path, 'utf8');
}

function count(source, pattern) {
  return [...source.matchAll(pattern)].length;
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function g00BrowserJobContract(job, block, contract) {
  const fields = ['name', 'runs-on', 'timeout-minutes'];
  if (usesRecoveryShards(job.id)) fields.push('strategy');
  if (!same(job.fields, [...fields, 'env', 'steps'])) {
    throw new Error('top-level job fields changed');
  }
  if (job.name !== contract.displayName) throw new Error('display name changed');
  if (job.steps.at(-1).with?.path !== 'test-results/') {
    throw new Error('failure artifact contract changed');
  }
  for (const binding of [
    'ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: ${{ steps.playwright.outputs.attempt-root }}',
    'PLAYWRIGHT_BROWSERS_PATH: ${{ steps.playwright.outputs.playwright-browsers-path }}',
    'NPM_CONFIG_USERCONFIG: ${{ steps.playwright.outputs.npm-userconfig }}',
    'NPM_CONFIG_GLOBALCONFIG: ${{ steps.playwright.outputs.npm-globalconfig }}'
  ]) {
    if (count(block, new RegExp(binding.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'gu')) !== 1) {
      throw new Error(`missing or duplicate setup output binding: ${binding}`);
    }
  }
  if (
    /\b(?:needs|continue-on-error):|GITHUB_ENV|\bnpx\b|\bnpm exec\b/imu.test(block) ||
    count(block, /\bmatrix:/gimu) !== (usesRecoveryShards(job.id) ? 1 : 0)
  ) {
    throw new Error('browser job exposes masking, aggregation, or raw executable routes');
  }
}

function stepExecutionContract(step, { condition, advisory, shell } = {}) {
  const label = step.name ?? step.run ?? step.uses;
  if ((step.run === undefined) === (step.uses === undefined)) {
    throw new Error(label + ' must have exactly one run or uses');
  }
  if (step.if !== condition) {
    if (condition === undefined) throw new Error(label + ' cannot set if');
    throw new Error(label + ' requires if: ' + condition);
  }
  if (step.continueOnError !== advisory) throw new Error(label + ' changed continue-on-error');
  if (step.workingDirectory !== undefined) throw new Error(label + ' cannot set working-directory');
  if (step.shell !== shell) throw new Error(label + ' changed the execution shell');
}

function compositeExecutionContract(action, setup, commands) {
  const [first, ...installs] = parseCompositeSteps(action);
  assertEqual(first?.uses, setup, 'setup action');
  stepExecutionContract(first);
  assertEqual(installs.map((step) => step.run), commands, 'install sequence');
  for (const step of installs) stepExecutionContract(step, { shell: 'bash' });
}

function requiredExecutionContract(job) {
  for (const key of ['if', 'continue-on-error', 'defaults']) {
    if (job.fields.includes(key)) throw new Error('required job cannot set ' + key);
  }
  assertEqual(job.needs, job.id === 'package' ? ['static-preflight'] : undefined, 'job needs');
  if (job.id === 'visual') {
    assertEqual(
      job.strategy,
      {
        'fail-fast': false,
        matrix: { project: ['chromium-desktop', 'chromium-tablet', 'chromium-mobile'] }
      },
      'visual device matrix'
    );
  } else if (usesRecoveryShards(job.id)) {
    assertEqual(
      job.strategy,
      { 'fail-fast': false, matrix: { shard: ['reader', 'video', 'other'] } },
      'recovery matrix'
    );
  } else if (job.fields.includes('strategy')) {
    throw new Error('dedicated jobs must run once');
  }
  const [bootstrap, checkout, setup, ...steps] = job.steps;
  stepExecutionContract(bootstrap, { shell: 'bash' });
  stepExecutionContract(checkout);
  stepExecutionContract(setup);
  assertEqual(setup.id, setup.uses.endsWith('setup-playwright') ? 'playwright' : 'node', 'setup ID');

  // The command sequence is checked independently. Only these actions may interrupt it.
  const browser = job.id === 'visual' || job.id.startsWith('browser-');
  const coverage = job.id === 'coverage';
  const hasUpload = browser || coverage || job.id === 'package';
  const upload = hasUpload ? steps.at(browser ? -1 : -2) : undefined;
  const comment = coverage ? steps.at(-1) : undefined;
  if (hasUpload) uploadContract(job.id, upload, browser);
  if (coverage) {
    assertEqual(comment?.uses, COMMENT_USE_WITH_COMMENT, 'PR comment position');
    stepExecutionContract(comment, {
      condition: "github.event_name == 'pull_request'",
      advisory: true
    });
  }
  for (const [index, step] of steps.entries()) {
    if (step === upload || step === comment) continue;
    if (step.uses !== undefined) throw new Error('unexpected action after setup');
    if (job.id === 'static-reporting-audits') {
      const reportId = ['boundaries', 'platform', 'tokens'][index];
      assertEqual(step.id, reportId, 'architecture report ID');
      stepExecutionContract(step, { condition: reportId ? undefined : 'always()', advisory: true });
    } else if (job.id === 'browser-smoke' && step.run === EXPECTED_RUNS['browser-smoke'][0]) {
      // The migration tests own a single required lane. Every lane still
      // builds a fresh production bundle and runs its installed checks.
      stepExecutionContract(step, { condition: "matrix.shard == 'other'" });
    } else {
      stepExecutionContract(step);
    }
  }
}

function uploadContract(jobId, upload, browser) {
  assertEqual(upload?.uses, UPLOAD_ARTIFACT_USE_WITH_COMMENT, 'artifact upload position');
  const condition = jobId === 'browser-firefox' ? 'always()' : 'failure()';
  stepExecutionContract(upload, { condition: browser ? condition : undefined });
  assertEqual(
    upload.with?.['if-no-files-found'],
    browser ? 'ignore' : 'error',
    'missing evidence policy'
  );
  const names = {
    visual: 'visual-reports-${{ matrix.project }}',
    package: 'release-summary'
  };
  const suffix = usesRecoveryShards(jobId) ? '-${{ matrix.shard }}' : '';
  assertEqual(upload.with?.name, names[jobId] ?? jobId + '-reports' + suffix, 'artifact name');
  const visualPaths = ['tests/visual/__output__/', 'build/reports/'];
  const firefoxRoot = '${{ steps.node.outputs.attempt-root }}';
  const requiredPaths = {
    visual: visualPaths,
    'browser-reader-panel': visualPaths,
    'browser-yaml': visualPaths,
    'browser-smoke': [...visualPaths, 'test-results/installed-recovery/'],
    'browser-firefox': [
      firefoxRoot + '/firefox-smoke-result.json',
      firefoxRoot + '/firefox-save-output/',
      firefoxRoot + '/release/manifest.json'
    ],
    coverage: ['coverage/coverage-summary.json', 'coverage/lcov.info'],
    package: ['build/reports/release-summary.md', 'build/reports/release-summary.json']
  };
  const paths = upload.with.path.split('\n');
  for (const path of requiredPaths[jobId] ?? ['test-results/']) {
    if (!paths.includes(path)) throw new Error('missing artifact path ' + path);
  }
}

function firefoxAcceptanceJobContract(block) {
  for (const binding of [
    'NPM_CONFIG_USERCONFIG: ${{ steps.node.outputs.npm-userconfig }}',
    'NPM_CONFIG_GLOBALCONFIG: ${{ steps.node.outputs.npm-globalconfig }}',
    'ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: ${{ steps.node.outputs.attempt-root }}',
    'PLAYWRIGHT_BROWSERS_PATH: ${{ steps.node.outputs.attempt-root }}/playwright-browsers'
  ]) {
    if (count(block, new RegExp(binding.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'gu')) !== 8)
      throw new Error(`Firefox acceptance attempt binding changed: ${binding}`);
  }
  if (
    /WEB_EXT_API_|owner-public-vars|firefox-submit-v1|release-provenance-v1|secrets\./u.test(block)
  )
    throw new Error('Firefox acceptance must remain synthetic and credential-free');
}

function staticOwnershipStepContract(job) {
  const ownershipSteps = job.steps.filter(
    (step) =>
      step.name === 'Verify canonical test suite ownership' ||
      String(step.run ?? '').includes('audit:test-suite-ownership')
  );
  if (ownershipSteps.length !== 1) {
    throw new Error('Static preflight must contain exactly one ownership step');
  }
  const [step] = ownershipSteps;
  if (
    step.name !== 'Verify canonical test suite ownership' ||
    step.run !==
      'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:test-suite-ownership:check'
  ) {
    throw new Error('Static preflight ownership step changed');
  }
}

function staticCatalogGateContract(preflightTasks) {
  const checks = preflightTasks.filter(
    (task) => task.id === 'i18n-catalog-check' || task.args.includes('i18n:catalog:check')
  );
  if (
    checks.length !== 1 ||
    checks[0].id !== 'i18n-catalog-check' ||
    checks[0].profile !== 'npm-script-standard-v1' ||
    !same(checks[0].args, ['i18n:catalog:check'])
  ) {
    throw new Error('Static preflight must check catalog drift exactly once');
  }
}

function staticG01GateContract(job) {
  const preflightIndex = job.steps.findIndex(
    (step) => step.run === 'node scripts/verify-preflight.mjs'
  );
  if (preflightIndex < 0) throw new Error('Static preflight baseline step is missing');

  for (const [offset, expected] of G01_STATIC_PREFLIGHT_SUFFIX.entries()) {
    const matches = job.steps.filter(
      (step) => step.name === expected.name || step.run === expected.run
    );
    if (matches.length !== 1) throw new Error(`Static preflight ${expected.name} is not unique`);
    const [step] = matches;
    if (
      step.name !== expected.name ||
      step.run !== expected.run ||
      job.steps[preflightIndex + offset + 1] !== step
    ) {
      throw new Error(`Static preflight ${expected.name} changed or reordered`);
    }
  }

  const runs = job.steps.flatMap((step) => (step.run ? [step.run] : []));
  if (runs.some((run) => run.includes('audit:performance:report') || /\bquality\b/u.test(run))) {
    throw new Error('Static preflight duplicates performance or invokes quality');
  }
}

function staticG02GateContract(job) {
  const preflightIndex = job.steps.findIndex(
    (step) => step.run === 'node scripts/verify-preflight.mjs'
  );
  if (preflightIndex < 0) throw new Error('Static preflight baseline step is missing');
  const matches = job.steps.filter(
    (step) =>
      step.name === G02_STATIC_PREFLIGHT_SUFFIX.name || step.run === G02_STATIC_PREFLIGHT_SUFFIX.run
  );
  if (matches.length !== 1) {
    throw new Error('Static preflight GitHub Actions supply-chain step is not unique');
  }
  const [step] = matches;
  const expectedIndex = preflightIndex + G01_STATIC_PREFLIGHT_SUFFIX.length + 1;
  if (
    step.name !== G02_STATIC_PREFLIGHT_SUFFIX.name ||
    step.run !== G02_STATIC_PREFLIGHT_SUFFIX.run ||
    job.steps[expectedIndex] !== step ||
    expectedIndex !== job.steps.length - 1
  ) {
    throw new Error('Static preflight GitHub Actions supply-chain step changed or reordered');
  }
}

function staticCssSelectorStepContract(job) {
  const matches = job.steps.filter(
    (step) => step.name === 'Lint Options CSS' || step.run === G01_CSS_SELECTOR_RUN
  );
  if (matches.length !== 1) throw new Error('Static style CSS selector step is not unique');
  const [step] = matches;
  if (step.name !== 'Lint Options CSS' || step.run !== G01_CSS_SELECTOR_RUN) {
    throw new Error('Static style CSS selector command changed');
  }
}

function bootstrapContract(source) {
  if (count(source, /\$\((?!\()/gu) !== 1 || !source.includes('$(compgen -e)')) {
    throw new Error('bootstrap must contain only the bounded compgen substitution');
  }
  for (const required of [
    'set -euo pipefail',
    'shopt -s nocasematch',
    'NODE_OPTIONS',
    'npm_config_*',
    '/proc/uptime',
    'set -o noclobber',
    'zendio-ci-command-start-v1',
    'umask 077'
  ]) {
    if (!source.includes(required)) throw new Error(`bootstrap is missing ${required}`);
  }
  if (/^\s*(?:node|npm|npx|git|mkdir|rm|curl|wget)\b/imu.test(source)) {
    throw new Error('bootstrap invokes an external command');
  }
}

export { parseCiWorkflowJobs };

export function checkCiWorkflowContract({
  workflow = readRequired(WORKFLOW_PATH),
  firefoxReleaseWorkflow = readRequired(FIREFOX_RELEASE_WORKFLOW_PATH),
  nodeAction = readRequired(NODE_ACTION_PATH),
  packageJson = readRequired(PACKAGE_JSON_PATH),
  playwrightAction = readRequired(PLAYWRIGHT_ACTION_PATH),
  preflightTasks = createPreflightTaskGraph().tasks,
  qualityCheck = readRequired(QUALITY_CHECK_PATH)
} = {}) {
  const failures = [];
  const check = (label, operation) => {
    try {
      operation();
    } catch (error) {
      failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  let parsed;
  check('workflow-parse', () => {
    parsed = parseCiWorkflowJobs(workflow);
    if (!same(parsed.order, JOB_ORDER)) throw new Error('job order changed');
    if (parsed.topLevelFields.includes('defaults'))
      throw new Error('workflow defaults are forbidden');
  });

  check('setup-node-deps', () => {
    compositeExecutionContract(nodeAction, SETUP_NODE_USE_WITH_COMMENT, [
      'node scripts/run-bounded-command.mjs --profile github-ci-install-v1'
    ]);
    for (const required of [
      "node-version-file: '.nvmrc'",
      'package-manager-cache: false',
      'id: install',
      'attempt-root:',
      'npm-userconfig:',
      'npm-globalconfig:'
    ]) {
      if (!nodeAction.includes(required)) throw new Error(`missing ${required}`);
    }
    if (/actions\/cache|^\s*cache:|run:\s+(?:npm|npx)\b|GITHUB_ENV/imu.test(nodeAction)) {
      throw new Error('setup-node-deps exposes a cache or raw package-manager route');
    }
  });

  check('setup-playwright', () => {
    compositeExecutionContract(playwrightAction, './.github/actions/setup-node-deps', [
      'node scripts/run-bounded-command.mjs --profile playwright-host-deps-platform-v1 -- chromium-with-host-deps',
      'node scripts/run-bounded-command.mjs --profile playwright-browser-install-v1 -- chromium-with-host-deps'
    ]);
    for (const required of [
      'playwright-browsers-path:',
      'NPM_CONFIG_USERCONFIG:',
      'NPM_CONFIG_GLOBALCONFIG:',
      'PLAYWRIGHT_BROWSERS_PATH:'
    ]) {
      if (!playwrightAction.includes(required)) throw new Error(`missing ${required}`);
    }
    if (
      /actions\/cache|^\s*cache:|run:\s+(?:npm|npx)\b|GITHUB_ENV|\$\{\{\s*inputs\./imu.test(
        playwrightAction
      )
    ) {
      throw new Error(
        'setup-playwright exposes cache, raw package-manager, or caller interpolation'
      );
    }
  });

  check('package-manager-declaration', () => {
    const parsedPackage = JSON.parse(packageJson);
    if (parsedPackage.packageManager || parsedPackage.devEngines?.packageManager) {
      throw new Error('package-manager auto-cache declaration is forbidden');
    }
    if (parsedPackage.scripts?.quality !== 'node scripts/quality-check.mjs') {
      throw new Error('quality route changed');
    }
    const browserRunner = 'npm run verify:runtime && node scripts/run-playwright.mjs test';
    if (
      parsedPackage.scripts['test:e2e:browser'] !==
        `${browserRunner} tests/visual/yaml-config.interaction.spec.ts` ||
      parsedPackage.scripts['test:e2e:browser:smoke'] !==
        `${browserRunner} tests/visual/migration-harness.spec.ts --project=chromium-desktop`
    ) {
      throw new Error('dedicated Chromium YAML or migration coverage changed');
    }
    if (!qualityCheck.includes("policyId: 'quality-v1'"))
      throw new Error('quality policy is missing');
    if (
      count(qualityCheck, /'audit-github-actions-supply-chain-check'/gu) !== 1 ||
      count(qualityCheck, /'audit:github-actions-supply-chain:check'/gu) !== 1
    ) {
      throw new Error('quality GitHub Actions supply-chain task changed or duplicated');
    }
  });

  check('github-actions-supply-chain', () => {
    const report = scanGitHubActionsSupplyChain();
    if (!report.ok || !same(report.summary, EXPECTED_ACTION_INVENTORY)) {
      throw new Error('shared GitHub Actions supply-chain inventory is not green');
    }
  });

  for (const jobId of parsed ? JOB_ORDER : []) {
    check(`job:${jobId}`, () => {
      const job = parsed.jobs.get(jobId);
      if (!job) throw new Error('job is missing');
      const [jobClass, timeout] = JOB_POLICY[jobId];
      if (job.runsOn !== 'ubuntu-24.04' || job.timeoutMinutes !== timeout) {
        throw new Error('runner or timeout taxonomy changed');
      }
      const [bootstrap, checkout, setup] = job.steps;
      if (
        bootstrap?.name !== 'Bootstrap command boundary' ||
        checkout?.uses !== CHECKOUT_USE_WITH_COMMENT
      ) {
        throw new Error('bootstrap and checkout must be the first two steps');
      }
      bootstrapContract(bootstrap.run ?? '');
      const setupAction =
        jobId === 'browser-firefox' || (!jobId.startsWith('browser-') && jobId !== 'visual')
          ? './.github/actions/setup-node-deps'
          : './.github/actions/setup-playwright';
      if (setup?.uses !== setupAction) throw new Error('setup action changed');
      const { block } = job;
      const expectedEnv = { ZENDIO_JOB_CLASS: jobClass, ZENDIO_JOB_TIMEOUT_MINUTES: timeout };
      if (usesRecoveryShards(jobId)) expectedEnv.ZENDIO_RECOVERY_SHARD = '${{ matrix.shard }}';
      if (
        !same(job.env, expectedEnv) ||
        count(block, /^\s+ZENDIO_JOB_CLASS:/gmu) !== 1 ||
        count(block, /^\s+ZENDIO_JOB_TIMEOUT_MINUTES:/gmu) !== 1
      ) {
        throw new Error('job class and timeout must be inherited from one job environment');
      }
      const runs = job.steps.slice(1).flatMap((step) => (step.run !== undefined ? [step.run] : []));
      if (!same(runs, EXPECTED_RUNS[jobId])) throw new Error('managed command sequence changed');
      for (const run of runs) {
        if (!run.startsWith('node ')) {
          throw new Error('raw or non-Node command route found');
        }
      }
      requiredExecutionContract(job);
      const g00Contract = G00_BROWSER_JOB_CONTRACTS[jobId];
      if (g00Contract) g00BrowserJobContract(job, block, g00Contract);
      if (jobId === 'browser-firefox') firefoxAcceptanceJobContract(block);
      if (jobId === 'static-preflight') {
        staticOwnershipStepContract(job);
        staticCatalogGateContract(preflightTasks);
        staticG01GateContract(job);
        staticG02GateContract(job);
      }
      if (jobId === 'static-style-and-locale') staticCssSelectorStepContract(job);
    });
  }

  check('bootstrap-equality', () => {
    const bodies = JOB_ORDER.map((jobId) => parsed?.jobs.get(jobId)?.steps[0]?.run);
    if (new Set(bodies).size !== 1) throw new Error('bootstrap source differs between jobs');
  });

  check('workflow-closed-routes', () => {
    if (/actions\/cache|^\s*cache:|GITHUB_ENV|\bnpx\b|\bpnpx\b|\bnpm exec\b/imu.test(workflow)) {
      throw new Error('workflow contains a cache, GITHUB_ENV, or raw executable route');
    }
  });

  check('release-required-jobs', () => {
    if (parsed) {
      const names = [...parsed.jobs.values()].flatMap((job) => {
        if (job.id === 'visual') {
          return job.strategy.matrix.project.map((project) =>
            job.name.replace('${{ matrix.project }}', project)
          );
        }
        if (usesRecoveryShards(job.id)) {
          return job.strategy.matrix.shard.map((shard) =>
            job.name.replace('${{ matrix.shard }}', shard)
          );
        }
        return [job.name];
      });
      assertEqual(names.sort(), [...RELEASE_REQUIRED_CI_JOBS].sort(), 'release job names');
    }
  });

  check('firefox-release-contract', () => {
    const result = checkFirefoxAmoReleaseWorkflowContract({ workflow: firefoxReleaseWorkflow });
    if (!result.ok) throw new Error(result.failures.join('; '));
  });

  return { ok: failures.length === 0, failures };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkCiWorkflowContract();
  if (!result.ok) {
    console.error('CI workflow contract failed:');
    for (const failure of result.failures) console.error(`- ${failure}`);
    process.exitCode = 1;
  } else if (!process.argv.includes('--check')) {
    console.log('CI workflow contract passed.');
  }
}
