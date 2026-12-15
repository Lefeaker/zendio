import { ChildProcess, spawn, spawnSync, type SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { PassThrough } from 'node:stream';
import { dirname, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildZipFixture } from '../../utils/zipFixtureBuilder';
import { createSharedFirefoxFixture } from '../../utils/firefoxBrowserInputFixture';
import {
  COMMAND_LIMITS,
  DIRECT_ROOT_COORDINATOR_GRAMMARS,
  PROFILE_IDS,
  R03_CI_JOB_SEQUENCE_RESERVATIONS,
  TASK_GRAPH_POLICIES,
  type CommandBoundaryProfileId,
  buildClosedCommandEnvironment,
  parseManagedCommandInvocationArgv,
  resolveCommandProfile,
  resolveFirefoxBrowserInput
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import {
  readCanonicalCommandRequest,
  runBoundedCommand,
  startBoundedCommand
} from '../../../scripts/utils/boundedCommand.mjs';
import {
  canonicalArtifactJson,
  createFirefoxReleaseArtifactManifest,
  verifyFirefoxReleaseArtifactManifest
} from '../../../scripts/utils/firefoxReleaseArtifactManifest.mjs';
import {
  FIREFOX_AMO_API_BASE_URL,
  FIREFOX_SUBMISSION_LIMITS,
  submitVerifiedFirefoxXpi
} from '../../../scripts/utils/firefoxExactXpiSubmit.mjs';
import {
  STANDALONE_SYNTHETIC_CONFIG,
  validateReleasePublicBuildConfig
} from '../../../scripts/utils/releasePublicBuildConfig.mjs';
import packageJson from '../../../package.json';

const temporaryRoots: string[] = [];
const TEST_RELEASE_BROWSERS: ('chrome' | 'firefox')[] = ['chrome', 'firefox'];
const NPM_LIFECYCLE_ALIASES = [
  'test',
  'test:unit',
  'test:e2e',
  'test:coverage',
  'format',
  'format:check',
  'lint:css',
  'quality',
  'verify:preflight',
  'test:unit:shards',
  'test:unit:shard:background',
  'test:unit:shard:content',
  'test:unit:shard:options',
  'test:unit:shard:shared',
  'test:unit:shard:tools',
  'test:e2e:shards',
  'test:e2e:shard:ai-chat',
  'test:e2e:shard:content',
  'test:e2e:shard:options',
  'test:e2e:shard:video',
  'test:e2e:browser:parallel',
  'visual:test:parallel',
  'test:ci',
  'verify:preflight:full'
] as const satisfies readonly (keyof typeof packageJson.scripts)[];
const ATTEMPT_CONFIG_PROPAGATION_CASES: Array<[CommandBoundaryProfileId, string[]]> = [
  ['dependency-cruiser-v1', []],
  ['node-script-standard-v1', ['scripts/verify-runtime.mjs']],
  ['npm-script-build-v1', ['build:fast']],
  ['npm-script-quick-v1', ['audit:ci-workflow:check']],
  ['npm-script-standard-v1', ['typecheck:strict']],
  ['prettier-v1', ['--check', 'tests/unit/scripts/boundedCommand.test.ts']],
  ['css-selector-v1', ['src/options/**/*.css']],
  [
    'vitest-v1',
    ['run', '--config', 'vitest.unit.config.ts', 'tests/unit/scripts/boundedCommand.test.ts']
  ]
];
const VERIFIED_NPM_LIFECYCLE_CONFIG_KEYS = [
  'npm_config_allow_scripts',
  'npm_config_cache',
  'npm_config_global_prefix',
  'npm_config_globalconfig',
  'npm_config_init_module',
  'npm_config_local_prefix',
  'npm_config_node_gyp',
  'npm_config_noproxy',
  'npm_config_npm_version',
  'npm_config_prefix',
  'npm_config_user_agent',
  'npm_config_userconfig'
];

type RequestValue = string | boolean | string[] | null;
type FirefoxMutation = 'upload' | 'version-submit' | 'source-patch';
const UUID_FAILURE_MODES: ('mismatch' | 'malformed' | 'timeout' | 'pre-publication')[] = [
  'mismatch',
  'malformed',
  'timeout',
  'pre-publication'
];
const UUID_OPTIONAL_EVIDENCE: ('absent' | 'present')[] = ['absent', 'present'];
const FIREFOX_CHANNELS: ('listed' | 'unlisted')[] = ['listed', 'unlisted'];
const UUID_RACES: ('appearance' | 'disappearance' | 'replacement' | 'byte-drift')[] = [
  'appearance',
  'disappearance',
  'replacement',
  'byte-drift'
];

function canonicalJsonBytes(value: Record<string, RequestValue>): Buffer {
  const sorted = Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
  );
  return Buffer.from(`${JSON.stringify(sorted, null, 2)}\n`);
}

function cleanEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    HOME: process.env.HOME ?? tmpdir(),
    TMPDIR: tmpdir(),
    ...extra
  };
}

function githubActionsLifecycleAttempt(): {
  attemptRoot: string;
  environment: Record<string, string>;
} {
  const runnerTemp = realpathSync(temporaryRoot());
  const runId = '123456';
  const runAttempt = '1';
  const job = 'lifecycle-contract';
  const attemptRoot = join(runnerTemp, `zendio-ci-node-${runId}-${runAttempt}-${job}`);
  mkdirSync(attemptRoot, { mode: 0o700 });
  chmodSync(attemptRoot, 0o700);
  return {
    attemptRoot,
    environment: {
      CI: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_JOB: job,
      GITHUB_RUN_ATTEMPT: runAttempt,
      GITHUB_RUN_ID: runId,
      RUNNER_TEMP: runnerTemp,
      ZENDIO_JOB_CLASS: 'generic-v1'
    }
  };
}

function verifiedNpmLifecycleEnvironment({
  event = 'lint:css',
  githubActions = false,
  includeLowercaseUserconfig = true,
  extra = {}
}: {
  event?: keyof typeof packageJson.scripts;
  githubActions?: boolean;
  includeLowercaseUserconfig?: boolean;
  extra?: Record<string, string>;
} = {}): NodeJS.ProcessEnv {
  const githubAttempt = githubActions ? githubActionsLifecycleAttempt() : null;
  const root = githubAttempt?.attemptRoot ?? realpathSync(temporaryRoot());
  installAttemptConfigs(root);
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  chmodSync(home, 0o700);
  // Build inputs from the installed runtime. Each case still exercises the real
  // profile resolver, including its runtime identity and lifecycle validation.
  const nodePath = realpathSync(process.execPath);
  const cliPath = realpathSync(join(dirname(nodePath), 'npm'));
  const runtimePrefix = resolve(dirname(nodePath), '..');
  const npmRoot = resolve(dirname(cliPath), '..');
  const userconfig = join(root, 'install/npm-userconfig');
  const globalconfig = join(root, 'install/npm-globalconfig');
  return cleanEnvironment({
    ...(githubAttempt?.environment ?? {}),
    HOME: home,
    INIT_CWD: resolve('.'),
    NODE: nodePath,
    NPM_CONFIG_GLOBALCONFIG: globalconfig,
    NPM_CONFIG_USERCONFIG: userconfig,
    PWD: resolve('.'),
    npm_command: 'run-script',
    npm_config_allow_scripts: '',
    npm_config_cache: join(home, '.npm'),
    npm_config_global_prefix: runtimePrefix,
    npm_config_globalconfig: globalconfig,
    npm_config_init_module: join(home, '.npm-init.js'),
    npm_config_local_prefix: resolve('.'),
    npm_config_node_gyp: join(npmRoot, 'node_modules/node-gyp/bin/node-gyp.js'),
    npm_config_noproxy: '',
    npm_config_npm_version: '11.19.0',
    npm_config_prefix: runtimePrefix,
    npm_config_user_agent: `npm/11.19.0 node/${process.version} ${process.platform} ${process.arch} workspaces/false${githubActions ? ' ci/github-actions' : ''}`,
    ...(includeLowercaseUserconfig ? { npm_config_userconfig: userconfig } : {}),
    npm_execpath: cliPath,
    npm_lifecycle_event: event,
    npm_lifecycle_script: packageJson.scripts[event],
    npm_node_execpath: nodePath,
    npm_package_json: resolve('package.json'),
    npm_package_name: packageJson.name,
    npm_package_version: packageJson.version,
    ...extra
  });
}

async function waitForActiveChild(
  handle: ReturnType<typeof startBoundedCommand>,
  previous: ReturnType<typeof startBoundedCommand>['child'] = null
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const child = handle.child;
    if (child && child !== previous) return child;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  throw new Error('TEST_ACTIVE_CHILD_NOT_OBSERVED');
}

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'zendio-command-boundary-'));
  chmodSync(root, 0o700);
  temporaryRoots.push(root);
  return root;
}

// CI fixtures model a clean checkout, independently of the developer's local .env files.
// Other directories still use the real private attempt roots created by each fixture.
function readCiFixtureDirectory(path: string): string[] {
  return path === resolve('.') ? ['package.json', 'package-lock.json'] : readdirSync(path);
}

function ciInstallFixture(jobClass = 'generic-v1', timeout = '30', job = 'unit-contract') {
  const runnerTemp = realpathSync(temporaryRoot());
  const output = join(runnerTemp, 'github-output');
  const startCentiseconds = '100000';
  const environment = cleanEnvironment({
    CI: 'true',
    GITHUB_ACTIONS: 'true',
    GITHUB_JOB: job,
    GITHUB_OUTPUT: output,
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_RUN_ID: '123456',
    ImageOS: 'ubuntu24',
    ImageVersion: '20260818.1',
    RUNNER_ARCH: 'X64',
    RUNNER_OS: 'Linux',
    RUNNER_TEMP: runnerTemp,
    ZENDIO_JOB_CLASS: jobClass,
    ZENDIO_JOB_TIMEOUT_MINUTES: timeout
  });
  writeFileSync(output, '', { mode: 0o600 });
  chmodSync(output, 0o600);
  writeFileSync(
    join(runnerTemp, `zendio-command-start-123456-2-${job}.receipt`),
    [
      'zendio-ci-command-start-v1',
      '123456',
      '2',
      job,
      jobClass,
      timeout,
      'Linux',
      'X64',
      'ubuntu24',
      '20260818.1',
      startCentiseconds,
      ''
    ].join('\n'),
    { mode: 0o600 }
  );
  return {
    environment,
    output,
    runnerTemp,
    operations: {
      readUptimeCentiseconds: () => 100010,
      readDirectoryOperation: readCiFixtureDirectory
    }
  };
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

type VitestIdentityFixturePaths = {
  root: string;
  profile: string;
  manifest: string;
  lock: string;
  installedPackage: string;
  installedBin: string;
  probe: string;
};

function copyFileBytes(source: string, destination: string) {
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  writeFileSync(destination, readFileSync(source));
}

function vitestIdentityFixture(): VitestIdentityFixturePaths {
  const root = temporaryRoot();
  const copiedPaths = [
    'package.json',
    'package-lock.json',
    'scripts/config/commandBoundaryProfiles.mjs',
    'scripts/config/runtimePolicy.mjs',
    'tools/npm-audit-regression/canonical-json.mjs',
    'tools/npm-audit-regression/runtime-discovery.mjs',
    'tools/npm-audit-regression/transition-validator.mjs',
    'tools/npm-audit-regression/manifests/r02-transition-v10.json',
    'node_modules/vitest/package.json',
    'node_modules/vitest/vitest.mjs'
  ];
  for (const relativePath of copiedPaths) {
    copyFileBytes(resolve(relativePath), join(root, relativePath));
  }
  const probe = join(root, 'probe.mjs');
  writeFileSync(
    probe,
    [
      "import { parseManagedCommandInvocationArgv, resolveCommandProfile } from './scripts/config/commandBoundaryProfiles.mjs';",
      'try {',
      "  if (process.argv[2] === 'resolve') {",
      "    const resolved = resolveCommandProfile('vitest-v1', ['run'], { environment: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR } });",
      '    process.stdout.write(`${JSON.stringify({ ok: true, executable: resolved.executable, argv: resolved.argv })}\\n`);',
      '  } else {',
      '    parseManagedCommandInvocationArgv(JSON.parse(process.argv[3]));',
      '    process.stdout.write(`${JSON.stringify({ ok: true })}\\n`);',
      '  }',
      '} catch (error) {',
      '  process.stdout.write(`${JSON.stringify({ ok: false, code: error?.code ?? error?.message ?? String(error) })}\\n`);',
      '}'
    ].join('\n')
  );
  return {
    root,
    profile: join(root, 'scripts/config/commandBoundaryProfiles.mjs'),
    manifest: join(root, 'package.json'),
    lock: join(root, 'package-lock.json'),
    installedPackage: join(root, 'node_modules/vitest/package.json'),
    installedBin: join(root, 'node_modules/vitest/vitest.mjs'),
    probe
  };
}

function replaceJsonFixture(path: string, before: string, after: string) {
  const source = readFileSync(path, 'utf8');
  expect(source.split(before)).toHaveLength(2);
  writeFileSync(path, source.replace(before, after));
}

function runVitestIdentityProbe(fixture: VitestIdentityFixturePaths, argv?: string[]): string {
  const result = spawnSync(
    process.execPath,
    [fixture.probe, argv ? 'parse' : 'resolve', ...(argv ? [JSON.stringify(argv)] : [])],
    {
      cwd: fixture.root,
      encoding: 'utf8',
      env: { HOME: fixture.root, TMPDIR: fixture.root }
    }
  );
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  return result.stdout;
}

function releaseAttemptFixture(
  browser: 'chrome' | 'edge' | 'firefox',
  phase: 'prepare' | 'publish' | 'submit' = 'prepare'
) {
  const runnerTemp = realpathSync(temporaryRoot());
  const runId = '123456';
  const runAttempt = '1';
  const jobClass =
    phase === 'prepare'
      ? `${browser}-prepare-v1`
      : browser !== 'firefox'
        ? `${browser}-publish-v1`
        : 'firefox-submit-v1';
  const rootName =
    jobClass === 'chrome-prepare-v1'
      ? `zendio-chrome-${runId}-${runAttempt}`
      : jobClass === 'firefox-prepare-v1'
        ? `zendio-firefox-${runId}-${runAttempt}`
        : jobClass === 'chrome-publish-v1' || jobClass === 'edge-publish-v1'
          ? `zendio-${browser}-publish-${runId}-${runAttempt}`
          : `zendio-firefox-submit-${runId}-${runAttempt}`;
  const attemptRoot = join(runnerTemp, rootName);
  mkdirSync(attemptRoot, { mode: 0o700 });
  chmodSync(attemptRoot, 0o700);
  const output = join(runnerTemp, 'github-output');
  writeFileSync(output, '', { mode: 0o600 });
  chmodSync(output, 0o600);
  return {
    attemptRoot,
    output,
    environment: cleanEnvironment({
      CI: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_JOB: `${browser}-${phase}`,
      GITHUB_OUTPUT: output,
      GITHUB_RUN_ATTEMPT: runAttempt,
      GITHUB_RUN_ID: runId,
      ImageOS: 'ubuntu24',
      ImageVersion: '20260818.1',
      RUNNER_ARCH: 'X64',
      RUNNER_OS: 'Linux',
      RUNNER_TEMP: runnerTemp,
      ZENDIO_JOB_CLASS: jobClass,
      ZENDIO_JOB_TIMEOUT_MINUTES:
        jobClass === 'chrome-prepare-v1'
          ? '75'
          : jobClass === 'firefox-prepare-v1'
            ? '120'
            : jobClass === 'chrome-publish-v1' || jobClass === 'edge-publish-v1'
              ? '60'
              : '90',
      ZENDIO_RUNNER_ENVIRONMENT: 'github-hosted'
    })
  };
}

describe('Edge release command boundary', () => {
  it('binds protected installation to the prepared commit and a separate attempt root', () => {
    const fixture = protectedCiInstallFixture('edge');
    const spec = resolveCommandProfile('github-ci-install-v1', [], {
      environment: fixture.environment,
      operations: fixture.operations
    });
    expect(spec.commandContext).toMatchObject({ protectedJob: true, jobClass: 'edge-publish-v1' });
    expect(spec.commandContext?.attemptRoot).toContain('/zendio-edge-publish-');
  });

  it('confines credentials to Edge mutation and rejects reruns, local invocation and bare routes', () => {
    const fixture = releaseAttemptFixture('edge', 'publish');
    const manifest = join(fixture.attemptRoot, 'manifest.json');
    const args = [
      '--publish',
      '--artifact-manifest',
      manifest,
      '--state-file',
      join(fixture.attemptRoot, 'store-state/edge/publish-state.json'),
      '--transport-mode',
      'github-artifact-v1'
    ];
    const environment = {
      ...fixture.environment,
      ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: 'a'.repeat(64),
      EDGE_CLIENT_ID: 'client',
      EDGE_API_KEY: 'key',
      EDGE_PRODUCT_ID: 'product'
    };
    const spec = resolveCommandProfile('edge-publish-v1', args, { environment });
    expect(spec.commandContext).toMatchObject({
      browser: 'edge',
      attemptRoot: fixture.attemptRoot
    });
    expect(spec.env.EDGE_API_KEY).toBe('key');
    expect(() =>
      resolveCommandProfile('edge-publish-v1', args, {
        environment: { ...environment, GITHUB_RUN_ATTEMPT: '2' }
      })
    ).toThrow();
    expect(() =>
      resolveCommandProfile('edge-publish-v1', args, { environment: cleanEnvironment() })
    ).toThrow();
    expect(() =>
      resolveCommandProfile(
        'edge-verify-v1',
        ['--manifest', manifest, '--transport-mode', 'github-artifact-v1'],
        { environment }
      )
    ).toThrow('STORE_CREDENTIAL_FORBIDDEN');
    expect(() =>
      resolveCommandProfile('edge-publish-v1', args, {
        environment: { ...environment, CWS_CLIENT_ID: 'unrelated-secret' }
      })
    ).toThrow('STORE_CREDENTIAL_FORBIDDEN');
    expect(() =>
      resolveCommandProfile('node-script-standard-v1', ['scripts/publish-edge-addons.mjs'], {
        environment: cleanEnvironment()
      })
    ).toThrow('NODE_SCRIPT_FIXED_OWNER_REQUIRED');
  });

  it.each([true, false])('validates terminal Edge operation evidence (valid=%s)', async (valid) => {
    const value = await initializedStoreFixture('edge');
    const spec = storeLeafSpec(value, true);
    const result = await runBoundedCommand(
      { profileId: 'edge-publish-v1', arguments: [] },
      {
        resolveProfile: () => spec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(value.statePath, {
            outcome: 'success',
            started: 'publish',
            completed: 'publish'
          });
          if (!valid)
            rewriteCanonicalOwnedJson(value.statePath, (state) => {
              state.publishOperationId = null;
            });
        })
      }
    );
    expect(result.ok).toBe(valid);
    if (!valid) expect(result.terminalReason).toBe('EDGE_STATE_OPERATION_INVALID');
    if (valid)
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'edge'] },
          { environment: value.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true });
  });

  it('requires a bound Edge verification receipt before initializing submission state', async () => {
    const value = await initializedStoreFixture('edge');
    expect(JSON.parse(readFileSync(value.statePath, 'utf8'))).toMatchObject({
      browser: 'edge',
      store: 'edge-addons-v1',
      artifactRole: 'extension-zip',
      uploadOperationId: null,
      publishOperationId: null
    });
    expect(value.statePath).toContain('/store-state/edge/publish-state.json');
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'edge'] },
        { environment: value.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: true });
    rewriteCanonicalOwnedJson(value.statePath, (state) => {
      state.uploadOperationId = 'unexpected';
    });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'edge'] },
        { environment: value.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false });
  });
});

function installAttemptConfigs(attemptRoot: string) {
  const installRoot = join(attemptRoot, 'install');
  mkdirSync(installRoot, { mode: 0o700 });
  chmodSync(installRoot, 0o700);
  for (const name of ['npm-userconfig', 'npm-globalconfig']) {
    const path = join(installRoot, name);
    writeFileSync(path, '', { mode: 0o600 });
    chmodSync(path, 0o600);
  }
}

function firefoxPlaywrightPhaseFixture() {
  const fixture = releaseAttemptFixture('firefox', 'prepare');
  const environment = fixture.environment;
  writeFileSync(
    join(
      dirname(fixture.attemptRoot),
      `zendio-command-start-${environment.GITHUB_RUN_ID}-${environment.GITHUB_RUN_ATTEMPT}-${environment.GITHUB_JOB}.receipt`
    ),
    [
      'zendio-ci-command-start-v1',
      environment.GITHUB_RUN_ID,
      environment.GITHUB_RUN_ATTEMPT,
      environment.GITHUB_JOB,
      environment.ZENDIO_JOB_CLASS,
      environment.ZENDIO_JOB_TIMEOUT_MINUTES,
      environment.RUNNER_OS,
      environment.RUNNER_ARCH,
      environment.ImageOS,
      environment.ImageVersion,
      String(Math.floor(uptime()) * 100),
      ''
    ].join('\n'),
    { flag: 'wx', mode: 0o600 }
  );
  installAttemptConfigs(fixture.attemptRoot);
  const userconfig = join(fixture.attemptRoot, 'install/npm-userconfig');
  const globalconfig = join(fixture.attemptRoot, 'install/npm-globalconfig');
  const browsersPath = join(fixture.attemptRoot, 'playwright-browsers');
  return {
    ...fixture,
    browsersPath,
    userconfig,
    globalconfig,
    phaseEnvironment: {
      ...fixture.environment,
      NPM_CONFIG_USERCONFIG: userconfig,
      NPM_CONFIG_GLOBALCONFIG: globalconfig,
      PLAYWRIGHT_BROWSERS_PATH: browsersPath,
      ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: fixture.attemptRoot
    }
  };
}

function firefoxAcceptanceFixture() {
  const fixture = ciInstallFixture('browser-v1', '60', 'browser-firefox');
  const install = resolveCommandProfile('github-ci-install-v1', [], {
    environment: fixture.environment,
    operations: fixture.operations
  });
  const attemptRoot = install.commandContext?.attemptRoot;
  if (typeof attemptRoot !== 'string') throw new Error('TEST_ATTEMPT_ROOT_INVALID');
  const browsersPath = join(attemptRoot, 'playwright-browsers');
  const environment = {
    ...fixture.environment,
    NPM_CONFIG_USERCONFIG: join(attemptRoot, 'install/npm-userconfig'),
    NPM_CONFIG_GLOBALCONFIG: join(attemptRoot, 'install/npm-globalconfig'),
    ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: attemptRoot,
    PLAYWRIGHT_BROWSERS_PATH: browsersPath
  };
  const smokeArgs = [
    '--manifest',
    join(attemptRoot, 'release/manifest.json'),
    '--transport-mode',
    'local-private-v1',
    '--result-json',
    join(attemptRoot, 'smoke.json')
  ];
  const prepareArgs = [
    '--config-mode',
    'standalone-synthetic',
    '--transport-mode',
    'local-private-v1',
    '--attempt-root',
    attemptRoot,
    '--dist-dir',
    join(attemptRoot, 'build/dist-firefox'),
    '--release-dir',
    join(attemptRoot, 'release'),
    '--result-json',
    join(attemptRoot, 'prepare.json')
  ];
  return { ...fixture, attemptRoot, browsersPath, environment, smokeArgs, prepareArgs };
}

function rewriteCanonicalOwnedJson(
  path: string,
  mutate: (value: Record<string, RequestValue>) => void
) {
  const value: Record<string, RequestValue> = JSON.parse(readFileSync(path, 'utf8'));
  mutate(value);
  const sorted = Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]])
  );
  writeFileSync(path, `${JSON.stringify(sorted)}\n`);
  chmodSync(path, 0o600);
}

function bindingAuthorityFields(path: string): string {
  return readFileSync(path, 'utf8').replace(
    /"state(?:Device|Inode|Mode|Size|Sha256)":"[^"]*",?/gu,
    ''
  );
}

function publishFirefoxUuidEvidence(
  statePath: string,
  channel: 'listed' | 'unlisted' = 'listed',
  uploadUuid = 'upload-uuid'
): { path: string; sha256: string } {
  const path = join(dirname(statePath), 'web-ext-upload/upload-uuid.json');
  const bytes = canonicalJsonBytes({ channel, uploadUuid, xpiCrcHash: 'e'.repeat(64) });
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  chmodSync(path, 0o600);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function writeStoreTerminalState(
  statePath: string,
  terminal: {
    outcome: 'pre-mutation-failure' | 'unknown-submission-state' | 'success';
    started?: 'upload' | 'publish' | 'version-submit' | 'source-patch';
    completed?: 'upload' | 'publish' | 'version-submit' | 'source-patch';
    uuidEvidence?: 'present' | 'absent';
    channel?: 'listed' | 'unlisted';
    signedXpiSha256?: string | null;
  }
) {
  let uploadUuidSha256: string | null = null;
  if (statePath.endsWith('/submission-state.json')) {
    const channel = terminal.channel ?? 'listed';
    const laterPrefix = ['version-submit', 'source-patch'].includes(terminal.started ?? '');
    const defaultPresent =
      laterPrefix || terminal.outcome === 'success' || terminal.completed !== undefined;
    if ((terminal.uuidEvidence ?? (defaultPresent ? 'present' : 'absent')) === 'present') {
      uploadUuidSha256 = publishFirefoxUuidEvidence(statePath, channel).sha256;
    }
  }
  rewriteCanonicalOwnedJson(statePath, (value) => {
    value.outcome = terminal.outcome;
    value.mutationInvoked = terminal.outcome !== 'pre-mutation-failure';
    value.retrySafe = terminal.outcome === 'pre-mutation-failure';
    value.errorCode =
      terminal.outcome === 'pre-mutation-failure'
        ? 'PRE_MUTATION_FAILURE'
        : terminal.outcome === 'success'
          ? null
          : 'UNKNOWN_SUBMISSION_STATE';
    value.recovery =
      terminal.outcome === 'pre-mutation-failure'
        ? 'retry'
        : terminal.outcome === 'success'
          ? 'none'
          : 'reconcile';
    if (value.browser === 'firefox') value.channel = terminal.channel ?? 'listed';
    if (terminal.outcome !== 'pre-mutation-failure') {
      if (value.browser !== 'firefox') {
        value.itemId = 'fixture-item';
        value.publisherIdFingerprint = 'a'.repeat(64);
        value.packageVersion = '1.0.0';
        value.archiveSha256 = 'b'.repeat(64);
        value.terminalResult = terminal.outcome === 'success' ? 'PENDING_REVIEW' : null;
        if (value.browser === 'edge') {
          value.uploadOperationId = '11111111-1111-1111-1111-111111111111';
          value.publishOperationId =
            terminal.started === 'publish' ? '22222222-2222-2222-2222-222222222222' : null;
        }
      } else {
        value.geckoId = 'fixture@example.test';
        value.xpiSha256 = 'c'.repeat(64);
        value.sourceArchiveSha256 = 'd'.repeat(64);
        value.uploadUuidSha256 = uploadUuidSha256;
        value.signedXpiSha256 = terminal.signedXpiSha256 ?? null;
        value.terminalResult = terminal.outcome === 'success' ? value.channel : null;
      }
    }
    delete value.lastStartedOperation;
    delete value.lastCompletedOperation;
    if (terminal.started) value.lastStartedOperation = terminal.started;
    if (terminal.completed) value.lastCompletedOperation = terminal.completed;
    value.stage = terminal.started
      ? terminal.started === terminal.completed
        ? `${terminal.started}-completed`
        : `${terminal.started}-started`
      : 'preflight';
  });
}

async function initializedStoreFixture(browser: 'chrome' | 'edge' | 'firefox') {
  const fixture = releaseAttemptFixture(browser, browser !== 'firefox' ? 'publish' : 'submit');
  installAttemptConfigs(fixture.attemptRoot);
  const manifest = join(fixture.attemptRoot, 'manifest.json');
  writeFileSync(manifest, `${browser}-bound-manifest`, { mode: 0o600 });
  const expectedManifestSha256 = sha256(manifest);
  const leaf = resolveCommandProfile('fixture-v1', ['success'], {
    environment: cleanEnvironment()
  });
  const verification = await runBoundedCommand(
    { profileId: `${browser}-verify-v1`, arguments: [] },
    {
      environment: fixture.environment,
      resolveProfile: () => ({
        ...leaf,
        profileId: `${browser}-verify-v1`,
        env: fixture.environment,
        commandContext: {
          attemptRoot: fixture.attemptRoot,
          browser,
          transport: 'github-artifact-v1',
          manifestPath: manifest,
          expectedManifestSha256
        }
      })
    }
  );
  if (!verification.ok) throw new Error('TEST_VERIFICATION_FAILED');
  const initialized = await runBoundedCommand(
    { profileId: 'release-state-init-v1', arguments: ['--browser', browser] },
    { environment: fixture.environment }
  );
  if (!initialized.ok) throw new Error('TEST_STATE_INIT_FAILED');
  const stateRoot = join(fixture.attemptRoot, 'store-state', browser);
  return {
    browser,
    fixture,
    manifest,
    expectedManifestSha256,
    statePath: join(
      stateRoot,
      browser !== 'firefox' ? 'publish-state.json' : 'submission-state.json'
    ),
    bindingPath: join(fixture.attemptRoot, 'receipts', `${browser}-state-binding.json`),
    uuidPath: join(stateRoot, 'web-ext-upload/upload-uuid.json')
  };
}

async function createFirefoxSubmissionBinding(attemptRoot: string) {
  const releaseDir = join(attemptRoot, 'adapter-release');
  const distDir = join(attemptRoot, 'adapter-dist');
  const sourceDir = join(attemptRoot, 'adapter-source');
  for (const path of [releaseDir, distDir, sourceDir]) mkdirSync(path, { mode: 0o700 });
  const publicConfig = validateReleasePublicBuildConfig({
    configMode: 'standalone-synthetic',
    environment: {
      ZENDIO_GA_MEASUREMENT_ID: STANDALONE_SYNTHETIC_CONFIG.measurementId,
      ZENDIO_GA_TRANSPORT_MODE: STANDALONE_SYNTHETIC_CONFIG.transportMode,
      ZENDIO_GA_PROXY_ENDPOINT: STANDALONE_SYNTHETIC_CONFIG.proxyEndpoint
    }
  });
  const version = publicConfig.policy.sentry.release;
  const extensionManifest = `${JSON.stringify({
    name: 'fixture',
    version,
    browser_specific_settings: { gecko: { id: 'fixture@example.test' } }
  })}\n`;
  writeFileSync(join(distDir, 'manifest.json'), extensionManifest);
  writeFileSync(join(sourceDir, 'README.md'), '# source\n');
  const xpiPath = join(releaseDir, 'fixture.xpi');
  const sourceArchivePath = join(releaseDir, 'fixture-source.zip');
  writeFileSync(xpiPath, buildZipFixture([{ path: 'manifest.json', content: extensionManifest }]));
  writeFileSync(sourceArchivePath, buildZipFixture([{ path: 'README.md', content: '# source\n' }]));
  chmodSync(xpiPath, 0o600);
  chmodSync(sourceArchivePath, 0o600);
  const manifest = await createFirefoxReleaseArtifactManifest({
    releaseDir,
    distDir,
    xpiPath,
    sourceArchivePath,
    git: { head: 'a'.repeat(40), tree: 'b'.repeat(40) },
    packageMetadata: { version, manifestVersion: version, geckoId: 'fixture@example.test' },
    toolchain: {
      node: 'v24.21.0',
      npm: '11.19.0',
      amoClient: 'direct-v5',
      bidiAdapter: 'webdriver-bidi-v1',
      geckodriver: '0.37.1',
      ws: '8.21.0',
      lockSha256: publicConfig.esbuild.lockSha256,
      esbuild: publicConfig.esbuild
    },
    gaConfig: {
      raw: publicConfig.rawValues,
      fingerprints: publicConfig.rawFingerprints,
      aggregateSha256: publicConfig.fingerprint
    },
    buildEnvironment: {
      policy: publicConfig.policy.id,
      policyDigest: publicConfig.policyDigest,
      defaults: publicConfig.policy,
      configMode: 'standalone-synthetic'
    }
  });
  const manifestPath = join(releaseDir, 'manifest.json');
  writeFileSync(manifestPath, canonicalArtifactJson(manifest), { mode: 0o600 });
  chmodSync(manifestPath, 0o600);
  return {
    binding: await verifyFirefoxReleaseArtifactManifest({
      manifestPath,
      transportMode: 'local-private-v1',
      expectedAttemptRoot: attemptRoot
    }),
    sourceArchivePath,
    xpiPath
  };
}

function storeLeafSpec(
  initialized: Awaited<ReturnType<typeof initializedStoreFixture>>,
  childSuccess: boolean
) {
  const leaf = resolveCommandProfile('fixture-v1', childSuccess ? ['success'] : ['exit', '7'], {
    environment: cleanEnvironment()
  });
  return {
    ...leaf,
    profileId:
      initialized.browser === 'firefox' ? 'firefox-submit-v1' : `${initialized.browser}-publish-v1`,
    env: initialized.fixture.environment,
    argv:
      initialized.browser === 'firefox'
        ? [...leaf.argv, '--saved-upload-uuid-path', initialized.uuidPath]
        : leaf.argv,
    commandContext: {
      attemptRoot: initialized.fixture.attemptRoot,
      browser: initialized.browser,
      statePath: initialized.statePath,
      manifestPath: initialized.manifest,
      expectedManifestSha256: initialized.expectedManifestSha256
    }
  };
}

function pendingFirefoxStoreLeafSpec(
  initialized: Awaited<ReturnType<typeof initializedStoreFixture>>,
  delayMs = '700'
) {
  const leaf = resolveCommandProfile('fixture-v1', ['delay', delayMs], {
    environment: cleanEnvironment()
  });
  return {
    ...leaf,
    profileId: 'firefox-submit-v1',
    env: initialized.fixture.environment,
    argv: [...leaf.argv, '--saved-upload-uuid-path', initialized.uuidPath],
    commandContext: {
      attemptRoot: initialized.fixture.attemptRoot,
      browser: 'firefox',
      statePath: initialized.statePath,
      manifestPath: initialized.manifest,
      expectedManifestSha256: initialized.expectedManifestSha256
    }
  };
}

function spawnAfter(
  action: () => void,
  afterClose?: () => void,
  onSpawn?: (child: ReturnType<typeof spawn>) => void
): typeof spawn {
  const operation = (command: string, args: readonly string[], options: SpawnOptions) => {
    action();
    const child = spawn(command, args, options);
    onSpawn?.(child);
    if (afterClose) child.once('close', afterClose);
    return child;
  };
  return operation as typeof spawn;
}

function gitValue(args: string[]): string {
  const result = spawnSync('/usr/bin/git', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' }
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function protectedCiInstallFixture(browser: 'chrome' | 'edge' | 'firefox') {
  const runnerTemp = realpathSync(temporaryRoot());
  const output = join(runnerTemp, 'github-output');
  const runId = '987654';
  const runAttempt = '1';
  const job = browser !== 'firefox' ? `${browser}-publish` : 'firefox-submit';
  const jobClass = browser !== 'firefox' ? `${browser}-publish-v1` : 'firefox-submit-v1';
  const timeout = browser !== 'firefox' ? '60' : '90';
  const startCentiseconds = '200000';
  writeFileSync(output, '', { mode: 0o600 });
  chmodSync(output, 0o600);
  writeFileSync(
    join(runnerTemp, `zendio-command-start-${runId}-${runAttempt}-${job}.receipt`),
    [
      'zendio-ci-command-start-v1',
      runId,
      runAttempt,
      job,
      jobClass,
      timeout,
      'Linux',
      'X64',
      'ubuntu24',
      '20260818.1',
      startCentiseconds,
      ''
    ].join('\n'),
    { mode: 0o600 }
  );
  return {
    runnerTemp,
    output,
    environment: cleanEnvironment({
      CI: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_JOB: job,
      GITHUB_OUTPUT: output,
      GITHUB_RUN_ATTEMPT: runAttempt,
      GITHUB_RUN_ID: runId,
      ImageOS: 'ubuntu24',
      ImageVersion: '20260818.1',
      RUNNER_ARCH: 'X64',
      RUNNER_OS: 'Linux',
      RUNNER_TEMP: runnerTemp,
      ZENDIO_EXPECTED_LOCK_SHA256: sha256(resolve('package-lock.json')),
      ZENDIO_EXPECTED_PACKAGE_SHA256: sha256(resolve('package.json')),
      ZENDIO_EXPECTED_RELEASE_SHA: gitValue(['rev-parse', 'HEAD']),
      ZENDIO_EXPECTED_RELEASE_TREE: gitValue(['rev-parse', 'HEAD^{tree}']),
      ZENDIO_JOB_CLASS: jobClass,
      ZENDIO_JOB_TIMEOUT_MINUTES: timeout,
      ZENDIO_RUNNER_ENVIRONMENT: 'github-hosted'
    }),
    operations: {
      readUptimeCentiseconds: () => 200010,
      readDirectoryOperation: readCiFixtureDirectory
    }
  };
}

function prepareCiInstallFixture(browser: 'chrome' | 'firefox') {
  const runnerTemp = realpathSync(temporaryRoot());
  const output = join(runnerTemp, 'github-output');
  const runId = '876543';
  const runAttempt = '1';
  const job = `${browser}-prepare`;
  const jobClass = `${browser}-prepare-v1`;
  const timeout = browser === 'chrome' ? '75' : '120';
  const startCentiseconds = '300000';
  writeFileSync(output, '', { mode: 0o600 });
  chmodSync(output, 0o600);
  writeFileSync(
    join(runnerTemp, `zendio-command-start-${runId}-${runAttempt}-${job}.receipt`),
    [
      'zendio-ci-command-start-v1',
      runId,
      runAttempt,
      job,
      jobClass,
      timeout,
      'Linux',
      'X64',
      'ubuntu24',
      '20260818.1',
      startCentiseconds,
      ''
    ].join('\n'),
    { mode: 0o600 }
  );
  return {
    runnerTemp,
    environment: cleanEnvironment({
      CI: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_JOB: job,
      GITHUB_OUTPUT: output,
      GITHUB_RUN_ATTEMPT: runAttempt,
      GITHUB_RUN_ID: runId,
      ImageOS: 'ubuntu24',
      ImageVersion: '20260818.1',
      RUNNER_ARCH: 'X64',
      RUNNER_OS: 'Linux',
      RUNNER_TEMP: runnerTemp,
      ZENDIO_JOB_CLASS: jobClass,
      ZENDIO_JOB_TIMEOUT_MINUTES: timeout,
      ZENDIO_RUNNER_ENVIRONMENT: 'github-hosted'
    }),
    operations: {
      readUptimeCentiseconds: () => 300010,
      readDirectoryOperation: readCiFixtureDirectory
    }
  };
}

function writeRequest(
  root: string,
  value: Record<string, RequestValue>,
  { canonical = true, mode = 0o600 }: { canonical?: boolean; mode?: number } = {}
): string {
  const request = join(root, 'command-request.json');
  const bytes = canonical
    ? canonicalJsonBytes(value)
    : Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
  writeFileSync(request, bytes, { mode });
  chmodSync(request, mode);
  return request;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop();
    if (root) rmSync(root, { force: true, recursive: true });
  }
});

describe('bounded command ownership', () => {
  it('admits only the exact Vitest 4.1.11 identity in an isolated repository fixture', () => {
    const accepted = vitestIdentityFixture();
    expect(sha256(accepted.installedPackage)).toBe(
      'a28126d97bcaf567da5bed69443b7f3bcd9a7a8c38c8b66e554686b6bb2c10e0'
    );
    expect(sha256(accepted.installedBin)).toBe(
      '39db22f579acf5639bbb17a261408debbde03f4692c0c439e77e7f13aeba74d6'
    );
    expect(runVitestIdentityProbe(accepted)).toBe(
      `${JSON.stringify({
        ok: true,
        executable: process.execPath,
        argv: [realpathSync(accepted.installedBin), 'run']
      })}\n`
    );

    const cases: Array<{
      expected: string;
      mutate: (fixture: VitestIdentityFixturePaths) => void;
    }> = [
      {
        expected: 'LOCK_IDENTITY_INVALID',
        mutate(fixture) {
          writeFileSync(
            fixture.profile,
            readFileSync(fixture.profile, 'utf8')
              .replace("rootSpec: '4.1.11'", "rootSpec: '4.1.9'")
              .replace("version: '4.1.11'", "version: '4.1.9'")
              .replace(
                'a28126d97bcaf567da5bed69443b7f3bcd9a7a8c38c8b66e554686b6bb2c10e0',
                'e12762a5b629bea6cbb2b0540a8a15c50f3098bb3193d3e319293b58b64c4ed9'
              )
          );
        }
      },
      {
        expected: 'LOCK_IDENTITY_INVALID',
        mutate(fixture) {
          replaceJsonFixture(fixture.manifest, '    "vitest": "4.1.11",', '    "vitest": "4.1.9",');
        }
      },
      {
        expected: 'LOCK_IDENTITY_INVALID',
        mutate(fixture) {
          replaceJsonFixture(
            fixture.lock,
            [
              '        "tsx": "^4.22.3",',
              '        "typescript": "^5.5.4",',
              '        "vitest": "4.1.11",'
            ].join('\n'),
            [
              '        "tsx": "^4.22.3",',
              '        "typescript": "^5.5.4",',
              '        "vitest": "4.1.9",'
            ].join('\n')
          );
        }
      },
      {
        expected: 'LOCK_IDENTITY_INVALID',
        mutate(fixture) {
          replaceJsonFixture(
            fixture.lock,
            '    "node_modules/vitest": {\n      "version": "4.1.11",',
            '    "node_modules/vitest": {\n      "version": "4.1.9",'
          );
        }
      },
      {
        expected: 'LOCK_IDENTITY_INVALID',
        mutate(fixture) {
          replaceJsonFixture(
            fixture.installedPackage,
            '  "type": "module",\n  "version": "4.1.11",',
            '  "type": "module",\n  "version": "4.1.9",'
          );
        }
      },
      {
        expected: 'BIN_METADATA_INVALID',
        mutate(fixture) {
          replaceJsonFixture(
            fixture.lock,
            '      "bin": {\n        "vitest": "vitest.mjs"\n      },',
            '      "bin": {\n        "vitest": "other.mjs"\n      },'
          );
        }
      },
      {
        expected: 'PACKAGE_DIGEST_INVALID',
        mutate(fixture) {
          writeFileSync(
            fixture.installedPackage,
            Buffer.concat([readFileSync(fixture.installedPackage), Buffer.from('\n')])
          );
        }
      },
      {
        expected: 'BIN_DIGEST_INVALID',
        mutate(fixture) {
          writeFileSync(
            fixture.installedBin,
            Buffer.concat([readFileSync(fixture.installedBin), Buffer.from('\n')])
          );
        }
      }
    ];

    for (const scenario of cases) {
      const fixture = vitestIdentityFixture();
      scenario.mutate(fixture);
      expect(runVitestIdentityProbe(fixture)).toBe(
        `${JSON.stringify({ ok: false, code: scenario.expected })}\n`
      );
    }

    for (const argv of [
      ['npx', 'vitest'],
      ['vitest', 'run'],
      ['node', 'node_modules/vitest/vitest.mjs', 'run']
    ]) {
      const fixture = vitestIdentityFixture();
      expect(runVitestIdentityProbe(fixture, argv)).toBe(
        `${JSON.stringify({ ok: false, code: 'LAUNCHER_INVALID' })}\n`
      );
    }
  });

  it('deep-freezes the finite profile, coordinator, timing, and policy registries', () => {
    expect(PROFILE_IDS).toContain('vitest-v1');
    expect(PROFILE_IDS).toContain('fixture-v1');
    expect(PROFILE_IDS).toContain('firefox-addons-lint-v1');
    expect(PROFILE_IDS).toEqual(
      expect.arrayContaining([
        'github-ci-install-v1',
        'playwright-host-deps-platform-v1',
        'playwright-browser-install-v1'
      ])
    );
    expect(new Set(PROFILE_IDS).size).toBe(PROFILE_IDS.length);
    expect(Object.isFrozen(PROFILE_IDS)).toBe(true);
    expect(Object.isFrozen(COMMAND_LIMITS)).toBe(true);
    expect(Object.isFrozen(COMMAND_LIMITS.browser)).toBe(true);
    expect(Object.isFrozen(TASK_GRAPH_POLICIES)).toBe(true);
    expect(DIRECT_ROOT_COORDINATOR_GRAMMARS.map((row) => row.path)).toEqual(
      [...DIRECT_ROOT_COORDINATOR_GRAMMARS].map((row) => row.path).sort()
    );
    expect(Number(COMMAND_LIMITS.browser.activeMs) + 50_000).toBe(1_430_000);
    expect(
      Number(COMMAND_LIMITS.install.activeMs) +
        COMMAND_LIMITS.install.termMs +
        COMMAND_LIMITS.install.killMs
    ).toBe(640_000);
    expect(
      Number(COMMAND_LIMITS.browserInstall.activeMs) +
        COMMAND_LIMITS.browserInstall.termMs +
        COMMAND_LIMITS.browserInstall.killMs
    ).toBe(940_000);
    expect(COMMAND_LIMITS.platform.activeMs).toBeNull();
  });

  it('registers the complete R03 predecessor profile set with immutable reservations', () => {
    const required: CommandBoundaryProfileId[] = [
      'release-provenance-v1',
      'release-runtime-check-v1',
      'isolated-build-v1',
      'chrome-prepare-v1',
      'chrome-verify-v1',
      'chrome-dry-run-v1',
      'chrome-publish-v1',
      'firefox-prepare-v1',
      'firefox-geckodriver-provision-v1',
      'firefox-verify-v1',
      'firefox-smoke-v1',
      'firefox-submit-v1',
      'release-job-outputs-v1',
      'release-result-field-v1',
      'release-state-init-v1',
      'release-state-check-v1',
      'local-install-v1',
      'npm-audit-context-v1',
      'npm-tree-read-v1'
    ];

    expect(PROFILE_IDS).toEqual(expect.arrayContaining(required));
    expect(Number(COMMAND_LIMITS.isolatedBuild.activeMs) + 10_000).toBe(640_000);
    expect(Number(COMMAND_LIMITS.chromePrepare.activeMs) + 10_000).toBe(730_000);
    expect(Number(COMMAND_LIMITS.chromeVerify.activeMs) + 10_000).toBe(310_000);
    expect(Number(COMMAND_LIMITS.chromePublish.activeMs) + 10_000).toBe(730_000);
    expect(Number(COMMAND_LIMITS.firefoxPrepare.activeMs) + 10_000).toBe(1_210_000);
    expect(Number(COMMAND_LIMITS.firefoxVerify.activeMs) + 10_000).toBe(490_000);
    expect(Number(COMMAND_LIMITS.firefoxSmoke.activeMs) + 10_000).toBe(450_000);
    expect(Number(COMMAND_LIMITS.geckodriverProvision.activeMs) + 10_000).toBe(910_000);
    expect(Number(COMMAND_LIMITS.firefoxSubmit.activeMs) + 10_000).toBe(2_710_000);
    expect(Number(COMMAND_LIMITS.stitch.activeMs) + 50_000).toBe(3_830_000);
    expect(
      Object.fromEntries(
        Object.entries(R03_CI_JOB_SEQUENCE_RESERVATIONS).map(([jobClass, rows]) => [
          jobClass,
          {
            owners: rows.map((row) => row.owner),
            totalMs: rows.reduce((total, row) => total + row.fullMs, 0),
            frozen: Object.isFrozen(rows) && rows.every((row) => Object.isFrozen(row))
          }
        ])
      )
    ).toEqual({
      'chrome-prepare-v1': {
        owners: [
          'github-ci-install-v1',
          'npm-script-standard-v1:github-actions-supply-chain',
          'release-runtime-check-v1',
          'release-provenance-v1:prepare',
          'isolated-build-v1',
          'chrome-prepare-v1',
          'release-job-outputs-v1',
          'platform:upload-artifact-v1',
          'release-provenance-v1:artifact-id',
          'release-provenance-v1:artifact-digest',
          'runner-finalization-v1'
        ],
        totalMs: 3_150_000,
        frozen: true
      },
      'firefox-prepare-v1': {
        owners: [
          'github-ci-install-v1',
          'npm-script-standard-v1:github-actions-supply-chain',
          'release-runtime-check-v1',
          'release-provenance-v1:prepare',
          'platform:playwright-host-deps-v1',
          'playwright-browser-install-v1',
          'firefox-geckodriver-provision-v1',
          'isolated-build-v1',
          'firefox-prepare-v1',
          'release-job-outputs-v1',
          'firefox-verify-v1',
          'firefox-smoke-v1',
          'platform:upload-artifact-v1',
          'release-provenance-v1:artifact-id',
          'release-provenance-v1:artifact-digest',
          'runner-finalization-v1'
        ],
        totalMs: 6_420_000,
        frozen: true
      },
      'chrome-publish-v1': {
        owners: [
          'github-ci-install-v1',
          'platform:download-artifact-v1',
          'chrome-verify-v1',
          'release-provenance-v1:reauthorize',
          'release-state-init-v1',
          'chrome-publish-v1',
          'release-state-check-v1',
          'platform:upload-state-v1',
          'runner-finalization-v1'
        ],
        totalMs: 2_130_000,
        frozen: true
      },
      'edge-publish-v1': {
        owners: [
          'github-ci-install-v1',
          'platform:download-artifact-v1',
          'edge-verify-v1',
          'release-provenance-v1:reauthorize',
          'release-state-init-v1',
          'edge-publish-v1',
          'release-state-check-v1',
          'platform:upload-state-v1',
          'runner-finalization-v1'
        ],
        totalMs: 2_130_000,
        frozen: true
      },
      'firefox-submit-v1': {
        owners: [
          'github-ci-install-v1',
          'platform:download-artifact-v1',
          'firefox-verify-v1',
          'release-provenance-v1:reauthorize',
          'release-state-init-v1',
          'firefox-submit-v1',
          'release-state-check-v1',
          'platform:upload-state-v1',
          'runner-finalization-v1'
        ],
        totalMs: 4_290_000,
        frozen: true
      }
    });
    expect(Object.isFrozen(R03_CI_JOB_SEQUENCE_RESERVATIONS)).toBe(true);
  });

  it('accepts only the exact finite release grammars', () => {
    const root = '/private/tmp/zendio-release-contract';
    const cases: Array<[CommandBoundaryProfileId, string[]]> = [
      [
        'release-provenance-v1',
        [
          'scripts/utils/releaseCiProvenance.mjs',
          '--prepare-authorization',
          '--expected-sha',
          'a'.repeat(40),
          '--required-jobs-source',
          'scripts/config/releaseRequiredCiJobs.mjs',
          '--authorization-record',
          `${root}/authorization.json`
        ]
      ],
      [
        'release-provenance-v1',
        ['scripts/utils/releaseArtifactManifest.mjs', '--validate-upload-artifact-id', '1']
      ],
      [
        'release-provenance-v1',
        [
          'scripts/utils/releaseArtifactManifest.mjs',
          '--normalize-upload-artifact-digest',
          'b'.repeat(64)
        ]
      ],
      ['release-runtime-check-v1', ['--check', '--config-mode', 'standalone-synthetic']],
      [
        'isolated-build-v1',
        [
          '--run-isolated-build',
          '--config-mode',
          'standalone-synthetic',
          '--browser',
          'chrome',
          '--dist-dir',
          `${root}/dist-chrome`,
          '--temp-dir',
          `${root}/tmp-chrome`
        ]
      ],
      [
        'chrome-prepare-v1',
        [
          '--config-mode',
          'standalone-synthetic',
          '--attempt-root',
          root,
          '--dist-dir',
          `${root}/dist-chrome`,
          '--release-dir',
          `${root}/release/chrome`,
          '--result-json',
          `${root}/release/chrome-result.json`
        ]
      ],
      [
        'firefox-prepare-v1',
        [
          '--config-mode',
          'owner-public-vars',
          '--transport-mode',
          'local-private-v1',
          '--attempt-root',
          root,
          '--dist-dir',
          `${root}/dist-firefox`,
          '--release-dir',
          `${root}/release/firefox`,
          '--authorization-record',
          `${root}/authorization.json`,
          '--result-json',
          `${root}/release/firefox-result.json`
        ]
      ],
      [
        'chrome-verify-v1',
        ['--manifest', `${root}/manifest.json`, '--transport-mode', 'local-private-v1']
      ],
      [
        'firefox-verify-v1',
        ['--manifest', `${root}/manifest.json`, '--transport-mode', 'github-artifact-v1']
      ],
      [
        'firefox-smoke-v1',
        [
          '--manifest',
          `${root}/manifest.json`,
          '--transport-mode',
          'local-private-v1',
          '--result-json',
          `${root}/smoke.json`
        ]
      ],
      [
        'chrome-dry-run-v1',
        [
          '--dry-run',
          '--zip',
          `${root}/release.zip`,
          '--artifact-manifest',
          `${root}/manifest.json`,
          '--state-file',
          `${root}/dry-state.json`,
          '--transport-mode',
          'local-private-v1'
        ]
      ],
      [
        'chrome-publish-v1',
        [
          '--publish',
          '--artifact-manifest',
          `${root}/manifest.json`,
          '--state-file',
          `${root}/publish-state.json`,
          '--transport-mode',
          'github-artifact-v1'
        ]
      ],
      [
        'firefox-submit-v1',
        [
          '--artifact-manifest',
          `${root}/manifest.json`,
          '--transport-mode',
          'github-artifact-v1',
          '--submission-state-file',
          `${root}/submission-state.json`,
          '--saved-upload-uuid-path',
          `${root}/upload-uuid.json`,
          '--channel',
          'listed'
        ]
      ],
      ['release-job-outputs-v1', ['--browser', 'chrome', '--result-json', `${root}/result.json`]],
      [
        'release-result-field-v1',
        ['--browser', 'firefox', '--result-json', `${root}/result.json`, '--field', 'xpiPath']
      ],
      ['release-state-init-v1', ['--browser', 'chrome']],
      ['release-state-check-v1', ['--browser', 'firefox']],
      ['local-install-v1', []],
      [
        'npm-audit-context-v1',
        ['--verify-baseline-context', '--baseline-manifest', `${root}/audit.json`]
      ],
      ['npm-tree-read-v1', ['ls', 'yauzl', 'crc-32', 'dependency-cruiser', 'yaml', '--all']]
    ];

    for (const [profileId, args] of cases) {
      expect(() =>
        parseManagedCommandInvocationArgv([
          'node',
          'scripts/run-bounded-command.mjs',
          '--profile',
          profileId,
          ...(args.length > 0 ? ['--', ...args] : [])
        ])
      ).not.toThrow();
    }

    for (const [profileId, args] of cases.filter(([, values]) => values.length > 1)) {
      expect(() =>
        parseManagedCommandInvocationArgv([
          'node',
          'scripts/run-bounded-command.mjs',
          '--profile',
          profileId,
          '--',
          ...[...args].reverse()
        ])
      ).toThrow();
    }
  });

  it('uses one closed parser for profile and direct-root invocations', () => {
    expect(
      parseManagedCommandInvocationArgv([
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'vitest-v1',
        '--',
        'run',
        '--config',
        'vitest.unit.config.ts'
      ])
    ).toEqual({
      kind: 'profile',
      profileId: 'vitest-v1',
      arguments: ['run', '--config', 'vitest.unit.config.ts'],
      separatorPresent: true
    });
    expect(
      parseManagedCommandInvocationArgv([
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'playwright-host-deps-platform-v1',
        '--',
        'firefox-with-host-deps'
      ])
    ).toMatchObject({
      profileId: 'playwright-host-deps-platform-v1',
      arguments: ['firefox-with-host-deps']
    });
    expect(
      parseManagedCommandInvocationArgv(['node', 'scripts/run-test-shards.mjs', 'unit', 'tools'])
    ).toEqual({
      kind: 'coordinator',
      coordinatorId: 'scripts/run-test-shards.mjs',
      arguments: ['unit', 'tools']
    });
    expect(
      parseManagedCommandInvocationArgv(['node', 'scripts/run-browser-test-shards.mjs', 'bundled'])
    ).toEqual({
      kind: 'coordinator',
      coordinatorId: 'scripts/run-browser-test-shards.mjs',
      arguments: ['bundled']
    });

    for (const argv of [
      ['npx', 'vitest'],
      ['node', 'scripts/run-bounded-command.mjs', '--profile'],
      ['node', 'scripts/run-bounded-command.mjs', '--profile', 'vitest-v1', 'run'],
      ['node', 'scripts/run-bounded-command.mjs', '--profile', 'vitest-v1', '--'],
      ['node', 'scripts/run-test-shards.mjs', 'unit', 'video'],
      ['node', 'scripts/run-browser-test-shards.mjs', 'firefox'],
      [
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'github-ci-install-v1',
        '--',
        'unexpected'
      ],
      [
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'playwright-browser-install-v1',
        '--',
        'webkit-with-host-deps'
      ]
    ]) {
      expect(() => parseManagedCommandInvocationArgv(argv)).toThrow();
    }
  });

  it('runs the bundled Chromium config through the locked local Playwright CLI', () => {
    const environment = cleanEnvironment();
    const ordinary = resolveCommandProfile('playwright-v1', ['test'], { environment });
    const bundled = resolveCommandProfile(
      'playwright-v1',
      [
        'test',
        '--config=playwright.bundled-chromium.config.ts',
        '--project=chromium-desktop',
        'tests/e2e/uiPrimitiveTokenParity.browser.test.ts'
      ],
      { environment }
    );

    expect(ordinary.argv[0]).toBe(resolve('scripts/run-playwright.mjs'));
    expect(bundled.executable).toBe(process.execPath);
    expect(bundled.argv[0]).toBe(resolve('node_modules/@playwright/test/cli.js'));
    expect(bundled.argv).not.toContain(resolve('scripts/run-playwright.mjs'));
  });

  it('reserves and binds the canonical GitHub CI install attempt before npm starts', () => {
    const fixture = ciInstallFixture();
    const profile = resolveCommandProfile('github-ci-install-v1', [], {
      environment: fixture.environment,
      operations: fixture.operations
    });
    const attemptRoot = join(fixture.runnerTemp, 'zendio-ci-node-123456-2-unit-contract');

    expect(profile.argv.slice(1)).toEqual([
      'ci',
      '--ignore-scripts',
      '--include=optional',
      '--no-audit',
      '--no-fund',
      `--userconfig=${attemptRoot}/install/npm-userconfig`,
      `--globalconfig=${attemptRoot}/install/npm-globalconfig`
    ]);
    expect(profile).toMatchObject({
      shell: false,
      tty: false,
      detached: process.platform !== 'win32',
      ciInstallOutputs: {
        path: fixture.output,
        lines: [
          `attempt-root=${attemptRoot}`,
          `npm-userconfig=${attemptRoot}/install/npm-userconfig`,
          `npm-globalconfig=${attemptRoot}/install/npm-globalconfig`
        ]
      }
    });
    expect(profile.env).toMatchObject({
      HOME: `${attemptRoot}/install`,
      NPM_CONFIG_USERCONFIG: `${attemptRoot}/install/npm-userconfig`,
      NPM_CONFIG_GLOBALCONFIG: `${attemptRoot}/install/npm-globalconfig`
    });
    expect(lstatSync(attemptRoot).mode & 0o777).toBe(0o700);
    expect(lstatSync(`${attemptRoot}/install`).mode & 0o777).toBe(0o700);
    expect(lstatSync(`${attemptRoot}/install/npm-userconfig`).mode & 0o777).toBe(0o600);
    expect(() =>
      resolveCommandProfile('github-ci-install-v1', [], {
        environment: fixture.environment,
        operations: fixture.operations
      })
    ).toThrow('CI_ATTEMPT_REUSED');
  });

  it('fails the CI install profile closed on stamp, budget, casing, output, and protected inputs', () => {
    const mutations = [
      (environment: NodeJS.ProcessEnv) => ({ ...environment, ZENDIO_JOB_TIMEOUT_MINUTES: '29' }),
      (environment: NodeJS.ProcessEnv) => ({ ...environment, imageos: environment.ImageOS }),
      (environment: NodeJS.ProcessEnv) => ({ ...environment, GITHUB_OUTPUT: '../output' }),
      (environment: NodeJS.ProcessEnv) => ({
        ...environment,
        ZENDIO_EXPECTED_RELEASE_SHA: '0'.repeat(40)
      })
    ];

    for (const mutate of mutations) {
      const fixture = ciInstallFixture();
      expect(() =>
        resolveCommandProfile('github-ci-install-v1', [], {
          environment: mutate(fixture.environment),
          operations: fixture.operations
        })
      ).toThrow();
      expect(existsSync(join(fixture.runnerTemp, 'zendio-ci-node-123456-2-unit-contract'))).toBe(
        false
      );
    }
  });

  it('reserves each full ordered release-job sequence at the stamp boundary before install', () => {
    const cases = [
      {
        jobClass: 'chrome-prepare-v1',
        timeoutMinutes: 75,
        startCentiseconds: 300_000,
        create: () => prepareCiInstallFixture('chrome')
      },
      {
        jobClass: 'firefox-prepare-v1',
        timeoutMinutes: 120,
        startCentiseconds: 300_000,
        create: () => prepareCiInstallFixture('firefox')
      },
      {
        jobClass: 'chrome-publish-v1',
        timeoutMinutes: 60,
        startCentiseconds: 200_000,
        create: () => protectedCiInstallFixture('chrome')
      },
      {
        jobClass: 'firefox-submit-v1',
        timeoutMinutes: 90,
        startCentiseconds: 200_000,
        create: () => protectedCiInstallFixture('firefox')
      }
    ];

    for (const row of cases) {
      const reservedCentiseconds = R03_CI_JOB_SEQUENCE_RESERVATIONS[row.jobClass].reduce(
        (total, reservation) => total + reservation.fullMs / 10,
        0
      );
      const boundaryUptime =
        row.startCentiseconds + row.timeoutMinutes * 60 * 100 - reservedCentiseconds;
      const passing = row.create();
      expect(() =>
        resolveCommandProfile('github-ci-install-v1', [], {
          environment: passing.environment,
          operations: { ...passing.operations, readUptimeCentiseconds: () => boundaryUptime }
        })
      ).not.toThrow();

      const failing = row.create();
      expect(() =>
        resolveCommandProfile('github-ci-install-v1', [], {
          environment: failing.environment,
          operations: { ...failing.operations, readUptimeCentiseconds: () => boundaryUptime + 1 }
        })
      ).toThrow('CI_JOB_BUDGET_INVALID');
      expect(
        readdirSync(failing.runnerTemp).some(
          (name) => name.startsWith('zendio-') && !name.startsWith('zendio-command-start-')
        )
      ).toBe(false);
    }
  });

  it.each(TEST_RELEASE_BROWSERS)(
    'binds the exact unprivileged %s prepare install root without protected outputs',
    (browser) => {
      const fixture = prepareCiInstallFixture(browser);
      const profile = resolveCommandProfile('github-ci-install-v1', [], {
        environment: fixture.environment,
        operations: fixture.operations
      });
      const expectedRoot = join(fixture.runnerTemp, `zendio-${browser}-876543-1`);
      expect(profile.commandContext).toMatchObject({
        attemptRoot: expectedRoot,
        jobClass: `${browser}-prepare-v1`,
        protectedJob: false
      });
      expect(lstatSync(expectedRoot).mode & 0o777).toBe(0o700);
    }
  );

  it.each(TEST_RELEASE_BROWSERS)(
    'binds the exact protected %s install inputs and release root',
    (browser) => {
      const fixture = protectedCiInstallFixture(browser);
      const profile = resolveCommandProfile('github-ci-install-v1', [], {
        environment: fixture.environment,
        operations: fixture.operations
      });
      const expectedRoot = join(
        fixture.runnerTemp,
        browser === 'chrome' ? 'zendio-chrome-publish-987654-1' : 'zendio-firefox-submit-987654-1'
      );

      expect(profile.commandContext).toMatchObject({
        attemptRoot: expectedRoot,
        jobClass: browser === 'chrome' ? 'chrome-publish-v1' : 'firefox-submit-v1',
        protectedJob: true
      });
      expect(profile.env).not.toHaveProperty('ZENDIO_EXPECTED_RELEASE_SHA');
      expect(profile.env).not.toHaveProperty('ZENDIO_EXPECTED_RELEASE_TREE');
      expect(profile.env).not.toHaveProperty('ZENDIO_EXPECTED_PACKAGE_SHA256');
      expect(profile.env).not.toHaveProperty('ZENDIO_EXPECTED_LOCK_SHA256');
      expect(lstatSync(expectedRoot).mode & 0o777).toBe(0o700);

      const bad = protectedCiInstallFixture(browser);
      expect(() =>
        resolveCommandProfile('github-ci-install-v1', [], {
          environment: { ...bad.environment, ZENDIO_EXPECTED_RELEASE_TREE: '0'.repeat(40) },
          operations: bad.operations
        })
      ).toThrow('CI_PROTECTED_INPUT_INVALID');
    }
  );

  it('owns one empty local attempt root and refuses reuse or CI authority', () => {
    const root = realpathSync(temporaryRoot());
    const environment = cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: root });
    const profile = resolveCommandProfile('local-install-v1', [], { environment });

    expect(profile.commandContext).toEqual({ attemptRoot: root, localInstall: true });
    expect(profile.argv.slice(1, 6)).toEqual([
      'ci',
      '--ignore-scripts',
      '--include=optional',
      '--no-audit',
      '--no-fund'
    ]);
    expect(lstatSync(join(root, 'install')).mode & 0o777).toBe(0o700);
    expect(lstatSync(join(root, 'install/npm-userconfig')).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(root, 'install/npm-globalconfig')).mode & 0o777).toBe(0o600);
    expect(() => resolveCommandProfile('local-install-v1', [], { environment })).toThrow();

    const foreign = realpathSync(temporaryRoot());
    expect(() =>
      resolveCommandProfile('local-install-v1', [], {
        environment: cleanEnvironment({
          CI: 'true',
          ZENDIO_LOCAL_ATTEMPT_ROOT: foreign
        })
      })
    ).toThrow('LOCAL_ENVIRONMENT_INVALID');
  });

  it('limits explicit local proxy transport to two fixed npm flags', () => {
    const directRoot = realpathSync(temporaryRoot());
    const proxyRoot = realpathSync(temporaryRoot());
    const direct = resolveCommandProfile('local-install-v1', [], {
      environment: cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: directRoot })
    });
    const selected = resolveCommandProfile('local-install-v1', ['--proxy=loopback-7890'], {
      environment: cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: proxyRoot })
    });
    const normalize = (value: string) => value.replaceAll(proxyRoot, directRoot);
    expect(selected.argv.slice(0, -2).map(normalize)).toEqual(direct.argv);
    expect(selected.argv.slice(-2)).toEqual([
      '--proxy=http://127.0.0.1:7890',
      '--https-proxy=http://127.0.0.1:7890'
    ]);
    expect(selected.argv).not.toContain('--proxy=loopback-7890');
    expect(
      Object.fromEntries(
        Object.entries(selected.env).map(([key, value]) => [key, normalize(value)])
      )
    ).toEqual(direct.env);
    expect(selected.commandContext).toEqual({ attemptRoot: proxyRoot, localInstall: true });
    expect(selected.limits).toEqual(direct.limits);
    expect(selected.limits).toEqual(COMMAND_LIMITS.install);
    expect(selected.executable).toBe(direct.executable);
    expect(selected.cwd).toBe(direct.cwd);
    expect(selected.stdio).toEqual(direct.stdio);
    expect(selected.shell).toBe(false);
    expect(selected.tty).toBe(false);
    expect(selected.detached).toBe(direct.detached);
    expect(lstatSync(proxyRoot).mode & 0o777).toBe(0o700);
    expect(lstatSync(join(proxyRoot, 'install')).mode & 0o777).toBe(0o700);
    for (const name of ['npm-userconfig', 'npm-globalconfig']) {
      const file = join(proxyRoot, 'install', name);
      expect(readFileSync(file, 'utf8')).toBe('');
      expect(lstatSync(file).mode & 0o777).toBe(0o600);
    }
    expect(() =>
      resolveCommandProfile('local-install-v1', ['--proxy=loopback-7890'], {
        environment: cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: proxyRoot })
      })
    ).toThrow('LOCAL_ATTEMPT_ROOT_INVALID');
    const postInstall = resolveCommandProfile('npm-tree-read-v1', ['ls', '--all'], {
      environment: cleanEnvironment({
        NPM_CONFIG_USERCONFIG: join(proxyRoot, 'install/npm-userconfig'),
        NPM_CONFIG_GLOBALCONFIG: join(proxyRoot, 'install/npm-globalconfig')
      })
    });
    expect(postInstall.argv.some((arg) => arg.includes('proxy'))).toBe(false);
    expect(Object.keys(postInstall.env).some((key) => /proxy/iu.test(key))).toBe(false);
  });

  it.each([
    ['--proxy=loopback-7891'],
    ['--proxy=http://127.0.0.1:7890'],
    ['--proxy=http://user:password@127.0.0.1:7890'],
    ['--proxy=https://127.0.0.1:7890'],
    ['--proxy=socks5://127.0.0.1:7890'],
    ['--proxy=localhost:7890'],
    ['--proxy', 'loopback-7890'],
    ['--proxy=loopback-7890', '--proxy=loopback-7890'],
    ['--proxy=loopback-7890', '--registry=https://example.invalid'],
    ['--proxy=loopback-7890', '--strict-ssl=false']
  ])('rejects unsupported local proxy arguments before setup: %j', (...args) => {
    const root = realpathSync(temporaryRoot());
    expect(() =>
      parseManagedCommandInvocationArgv([
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'local-install-v1',
        '--',
        ...args
      ])
    ).toThrow();
    expect(() =>
      resolveCommandProfile('local-install-v1', args, {
        environment: cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: root })
      })
    ).toThrow();
    expect(readdirSync(root)).toEqual([]);
  });

  it.each([
    ['HTTP_PROXY', 'http://127.0.0.1:7890'],
    ['HTTPS_PROXY', 'http://127.0.0.1:7890'],
    ['ALL_PROXY', 'socks5://127.0.0.1:7890'],
    ['http_proxy', 'http://127.0.0.1:7890'],
    ['npm_config_proxy', 'http://127.0.0.1:7890'],
    ['CUSTOM_PROXY_ROUTE', 'loopback-7890'],
    ['NODE_EXTRA_CA_CERTS', '/tmp/custom.pem'],
    ['NODE_OPTIONS', '--dns-result-order=ipv4first'],
    ['CI', 'true'],
    ['GITHUB_ACTIONS', 'true']
  ])('keeps selected local proxy isolated from ambient authority %s', (key, value) => {
    const root = realpathSync(temporaryRoot());
    expect(() =>
      resolveCommandProfile('local-install-v1', ['--proxy=loopback-7890'], {
        environment: cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: root, [key]: value })
      })
    ).toThrow();
    expect(readdirSync(root)).toEqual([]);
  });

  it('admits the selector only in the local install public grammar', () => {
    expect(
      parseManagedCommandInvocationArgv([
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'local-install-v1',
        '--',
        '--proxy=loopback-7890'
      ])
    ).toMatchObject({ profileId: 'local-install-v1', arguments: ['--proxy=loopback-7890'] });
    const otherProfiles: CommandBoundaryProfileId[] = ['github-ci-install-v1', 'npm-ci-v1'];
    for (const profileId of otherProfiles) {
      const root = realpathSync(temporaryRoot());
      expect(() =>
        resolveCommandProfile(profileId, ['--proxy=loopback-7890'], {
          environment: cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: root })
        })
      ).toThrow();
      expect(readdirSync(root)).toEqual([]);
    }
  });

  it('recovers local post-install authority only from the exact empty owner npm configs', () => {
    const root = realpathSync(temporaryRoot());
    installAttemptConfigs(root);
    const environment = cleanEnvironment({
      NPM_CONFIG_USERCONFIG: join(root, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(root, 'install/npm-globalconfig')
    });
    delete environment.ZENDIO_LOCAL_ATTEMPT_ROOT;
    const profile = resolveCommandProfile('npm-tree-read-v1', ['ls', '--all'], { environment });
    expect(profile.commandContext).toEqual({ attemptRoot: root });
    expect(profile.env).toMatchObject({
      NPM_CONFIG_USERCONFIG: join(root, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(root, 'install/npm-globalconfig')
    });
    expect(() =>
      resolveCommandProfile('npm-tree-read-v1', ['ls', '--all'], {
        environment: { ...environment, npm_config_registry: 'https://example.invalid/' }
      })
    ).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
    expect(() =>
      resolveCommandProfile('npm-tree-read-v1', ['ls', '--all'], {
        environment: {
          ...environment,
          NPM_CONFIG_USERCONFIG: environment.NPM_CONFIG_GLOBALCONFIG,
          NPM_CONFIG_GLOBALCONFIG: environment.NPM_CONFIG_USERCONFIG
        }
      })
    ).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
  });

  it('binds geckodriver provisioning to one exact attempt-local output without store authority', () => {
    const root = realpathSync(temporaryRoot());
    installAttemptConfigs(root);
    const outputDir = join(root, 'geckodriver');
    const environment = cleanEnvironment({
      NPM_CONFIG_USERCONFIG: join(root, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(root, 'install/npm-globalconfig'),
      ZENDIO_LOCAL_ATTEMPT_ROOT: root
    });
    const profile = resolveCommandProfile(
      'firefox-geckodriver-provision-v1',
      ['--output-dir', outputDir],
      {
        environment,
        operations: {
          fixedTrackedFileOperation: () => resolve('scripts/provision-geckodriver.mjs')
        }
      }
    );

    expect(profile).toMatchObject({
      executable: process.execPath,
      argv: [resolve('scripts/provision-geckodriver.mjs'), '--output-dir', outputDir],
      limits: COMMAND_LIMITS.geckodriverProvision,
      commandContext: {
        attemptRoot: root,
        outputDir,
        geckodriverProvision: true
      }
    });
    expect(profile.env).not.toHaveProperty('WEB_EXT_API_KEY');
    expect(profile.env).not.toHaveProperty('WEB_EXT_API_SECRET');
    expect(() =>
      resolveCommandProfile(
        'firefox-geckodriver-provision-v1',
        ['--output-dir', join(root, 'other')],
        {
          environment,
          operations: {
            fixedTrackedFileOperation: () => resolve('scripts/provision-geckodriver.mjs')
          }
        }
      )
    ).toThrow('GECKODRIVER_OUTPUT_DIRECTORY_INVALID');
    expect(() =>
      resolveCommandProfile('firefox-geckodriver-provision-v1', ['--output-dir', outputDir], {
        environment: { ...environment, WEB_EXT_API_SECRET: 'forbidden' },
        operations: {
          fixedTrackedFileOperation: () => resolve('scripts/provision-geckodriver.mjs')
        }
      })
    ).toThrow('STORE_CREDENTIAL_FORBIDDEN');
  });

  it.each(['.env', '.env.production.local', '.env.dangling'])(
    'blocks root %s before creating a CI attempt or invoking npm',
    (entry) => {
      const fixture = ciInstallFixture('generic-v1', '30');
      const attemptRoot = join(
        fixture.runnerTemp,
        `zendio-ci-node-${fixture.environment.GITHUB_RUN_ID}-${fixture.environment.GITHUB_RUN_ATTEMPT}-${fixture.environment.GITHUB_JOB}`
      );
      expect(() =>
        resolveCommandProfile('github-ci-install-v1', [], {
          environment: fixture.environment,
          operations: { ...fixture.operations, readDirectoryOperation: () => [entry] }
        })
      ).toThrow('CI_ENV_FILE_FORBIDDEN');
      expect(existsSync(attemptRoot)).toBe(false);
    }
  );

  it('routes active R03 fixed files through owned profiles and blocks generic bypasses', () => {
    const root = realpathSync(temporaryRoot());
    installAttemptConfigs(root);
    const environment = cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: root });

    const prepareArguments = [
      '--config-mode',
      'standalone-synthetic',
      '--attempt-root',
      root,
      '--dist-dir',
      join(root, 'dist-chrome'),
      '--release-dir',
      join(root, 'release'),
      '--result-json',
      join(root, 'result.json')
    ];
    const prepareProfile = resolveCommandProfile('chrome-prepare-v1', prepareArguments, {
      environment
    });
    expect(prepareProfile.executable).toBe(process.execPath);
    expect(prepareProfile.argv).toEqual([
      resolve('scripts/prepare-chrome-release.mjs'),
      ...prepareArguments
    ]);
    expect(() =>
      parseManagedCommandInvocationArgv([
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'chrome-prepare-v1',
        '--',
        ...prepareArguments
      ])
    ).not.toThrow();

    for (const path of [
      'scripts/prepare-chrome-release.mjs',
      'scripts/submit-firefox-amo-release.mjs',
      'scripts/utils/releaseCiProvenance.mjs',
      'scripts/utils/releaseArtifactManifest.mjs',
      'scripts/package.mjs',
      'scripts/package-firefox.mjs',
      'tools/report-chrome-webstore-release-workflow.mjs',
      'tools/report-firefox-amo-release-workflow.mjs'
    ]) {
      expect(() =>
        parseManagedCommandInvocationArgv([
          'node',
          'scripts/run-bounded-command.mjs',
          '--profile',
          'node-script-standard-v1',
          '--',
          path
        ])
      ).toThrow('NODE_SCRIPT_FIXED_OWNER_REQUIRED');
    }

    for (const name of [
      'audit:chrome-webstore-release:check',
      'audit:firefox-amo-release:report',
      'audit:firefox-amo-release:check',
      'audit:github-actions-supply-chain:report',
      'audit:github-actions-supply-chain:check'
    ]) {
      expect(() =>
        parseManagedCommandInvocationArgv([
          'node',
          'scripts/run-bounded-command.mjs',
          '--profile',
          'npm-script-standard-v1',
          '--',
          name
        ])
      ).not.toThrow();
    }
  });

  it('admits only exact contained release-audit forwarded argument grammars', () => {
    const root = realpathSync(temporaryRoot());
    installAttemptConfigs(root);
    const dist = join(root, 'dist');
    const archive = join(root, 'release.zip');
    const environment = cleanEnvironment({ ZENDIO_LOCAL_ATTEMPT_ROOT: root });
    const names = [
      'audit:release-surface:report',
      'audit:ga:client-secret',
      'audit:ga:release-surface'
    ];
    for (const name of names) {
      for (const forwarded of [
        ['--dist', dist],
        ['--dist', dist, '--archive', archive]
      ]) {
        expect(() =>
          resolveCommandProfile('npm-script-standard-v1', [name, '--', ...forwarded], {
            environment
          })
        ).not.toThrow();
      }
    }

    for (const args of [
      ['audit:release-surface:report', '--', '--archive', archive, '--dist', dist],
      ['audit:ga:client-secret', '--', '--dist', dist, '--archive', archive, '--extra'],
      ['audit:ga:release-surface', '--', '--dist', 'dist'],
      ['audit:ga:docs', '--', '--dist', dist],
      ['audit:release-surface:report', '--', '--dist', dist, '--archive', dist]
    ]) {
      expect(() =>
        resolveCommandProfile('npm-script-standard-v1', args, { environment })
      ).toThrow();
    }
    expect(() =>
      resolveCommandProfile(
        'npm-script-standard-v1',
        ['audit:ga:client-secret', '--', '--dist', join(realpathSync(temporaryRoot()), 'dist')],
        { environment }
      )
    ).toThrow('RELEASE_PATH_OUTSIDE_ATTEMPT');
  });

  describe.each(['run', 'run-script'])('npm %s lifecycle for quality', (command) => {
    const environment = () =>
      verifiedNpmLifecycleEnvironment({
        event: 'build:firefox',
        extra: { npm_command: command }
      });

    it('hands the verified environment to quality', async () => {
      const { buildQualityCommandEnvironment } =
        await import('../../../scripts/utils/buildQualityCommandEnvironment.mjs');
      const input = environment();
      const result = buildQualityCommandEnvironment(input);
      expect(result.NPM_CONFIG_USERCONFIG).toBe(input.NPM_CONFIG_USERCONFIG);
      expect(result.NPM_CONFIG_GLOBALCONFIG).toBe(input.NPM_CONFIG_GLOBALCONFIG);
      expect(result).not.toHaveProperty('npm_config_cache');
    });

    it.each([
      ['npm_config_registry', 'https://injected.invalid/'],
      ['npm_config_allow_scripts', '*'],
      ['npm_config_prefix', '/tmp/injected'],
      ['npm_lifecycle_script', 'node injected.mjs'],
      ['npm_command', 'install'],
      ['npm_config_noproxy', '*'],
      ['HTTPS_PROXY', 'http://injected.invalid']
    ] as const)('rejects a %s override', async (key, value) => {
      const { buildQualityCommandEnvironment } =
        await import('../../../scripts/utils/buildQualityCommandEnvironment.mjs');
      const input = { ...environment(), [key]: value };
      expect(() => buildQualityCommandEnvironment(input)).toThrow();
    });
  });

  it('admits fixed noncredentialed Firefox builds without release context and rejects caller overrides', () => {
    const environment = cleanEnvironment();
    for (const alias of [
      'build:firefox',
      'build:firefox:fast',
      'build:firefox:dev',
      'build:firefox:isolated'
    ]) {
      const command = resolveCommandProfile('npm-script-build-v1', [alias], { environment });
      expect(command.argv).toContain(alias);
      expect(() =>
        resolveCommandProfile('npm-script-build-v1', [alias, '--', '--outdir', '/tmp/override'], {
          environment
        })
      ).toThrow('NPM_SCRIPT_ARGUMENTS_INVALID');
      expect(() =>
        resolveCommandProfile('npm-script-standard-v1', [alias], { environment })
      ).toThrow('NPM_SCRIPT_INVALID');
    }
    for (const alias of ['build:firefox:prod:ga', 'package:firefox', 'release:firefox']) {
      expect(() => resolveCommandProfile('npm-script-build-v1', [alias], { environment })).toThrow(
        'NPM_SCRIPT_INVALID'
      );
    }
    expect(packageJson.scripts['build:firefox:isolated']).toBe(
      'node scripts/build.mjs --mode=prod --skip-checks --firefox --outdir build/dist-firefox'
    );
  });

  it('admits the seven G01 audit aliases only through the standard npm profile', () => {
    const environment = cleanEnvironment();
    const aliases = [
      'audit:active-documents:check',
      'audit:active-documents:report',
      'audit:content-css-packs:check',
      'audit:content-css-packs:report',
      'audit:design-tokens:check',
      'audit:ui-production-ownership:check',
      'audit:ui-production-ownership:report'
    ];

    for (const alias of aliases) {
      expect(() =>
        resolveCommandProfile('npm-script-standard-v1', [alias], { environment })
      ).not.toThrow();
      expect(() => resolveCommandProfile('npm-script-quick-v1', [alias], { environment })).toThrow(
        'NPM_SCRIPT_INVALID'
      );
    }

    expect(() =>
      resolveCommandProfile('npm-script-standard-v1', ['audit:unknown-g01-check'], {
        environment
      })
    ).toThrow('NPM_SCRIPT_INVALID');
  });

  it.each(ATTEMPT_CONFIG_PROPAGATION_CASES)(
    'normalizes the complete verified npm lifecycle config for %s',
    (profileId, args) => {
      const environment = verifiedNpmLifecycleEnvironment();
      const originalEnvironment = { ...environment };
      const userconfig = environment.NPM_CONFIG_USERCONFIG;
      const globalconfig = environment.NPM_CONFIG_GLOBALCONFIG;
      if (typeof userconfig !== 'string' || typeof globalconfig !== 'string')
        throw new Error('TEST_NPM_CONFIG_INVALID');
      expect(
        Object.keys(environment)
          .filter((key) => key.startsWith('npm_config_'))
          .sort()
      ).toEqual(VERIFIED_NPM_LIFECYCLE_CONFIG_KEYS);

      const spec = resolveCommandProfile(profileId, args, { environment });

      expect(spec.env).toMatchObject({
        NPM_CONFIG_USERCONFIG: userconfig,
        NPM_CONFIG_GLOBALCONFIG: globalconfig
      });
      expect(
        Object.keys(spec.env)
          .filter((key) => key.toLowerCase().startsWith('npm_config_'))
          .sort()
      ).toEqual(['NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_USERCONFIG']);
      expect(spec.commandContext).toMatchObject({
        attemptConfigAuthority: true,
        attemptRoot: dirname(dirname(userconfig)),
        userconfig,
        globalconfig
      });
      expect(environment).toEqual(originalEnvironment);
    }
  );

  it.each(ATTEMPT_CONFIG_PROPAGATION_CASES)(
    'normalizes the complete verified GitHub Actions npm lifecycle config for %s',
    (profileId, args) => {
      const environment = verifiedNpmLifecycleEnvironment({ githubActions: true });
      const originalEnvironment = { ...environment };
      const userconfig = environment.NPM_CONFIG_USERCONFIG;
      const globalconfig = environment.NPM_CONFIG_GLOBALCONFIG;
      if (typeof userconfig !== 'string' || typeof globalconfig !== 'string')
        throw new Error('TEST_NPM_CONFIG_INVALID');

      const spec = resolveCommandProfile(profileId, args, { environment });

      expect(spec.env).toMatchObject({
        CI: 'true',
        GITHUB_ACTIONS: 'true',
        NPM_CONFIG_USERCONFIG: userconfig,
        NPM_CONFIG_GLOBALCONFIG: globalconfig
      });
      expect(
        Object.keys(spec.env)
          .filter((key) => key.toLowerCase().startsWith('npm_config_'))
          .sort()
      ).toEqual(['NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_USERCONFIG']);
      expect(spec.commandContext).toMatchObject({
        attemptConfigAuthority: true,
        attemptRoot: dirname(dirname(userconfig)),
        userconfig,
        globalconfig
      });
      expect(environment).toEqual(originalEnvironment);
    }
  );

  it('revalidates lifecycle inputs on each profile resolution', () => {
    const environment = verifiedNpmLifecycleEnvironment();
    const resolveProfile = () =>
      resolveCommandProfile('node-script-standard-v1', ['scripts/verify-runtime.mjs'], {
        environment
      });

    expect(resolveProfile().commandContext).toMatchObject({ attemptConfigAuthority: true });
    environment.npm_lifecycle_script = 'forged-after-first-resolution';
    expect(resolveProfile).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
  });

  it.each(NPM_LIFECYCLE_ALIASES)(
    'admits the verified npm lifecycle projection for active alias %s',
    (event) => {
      const environment = verifiedNpmLifecycleEnvironment({
        event,
        includeLowercaseUserconfig: false
      });
      const spec = resolveCommandProfile(
        'node-script-standard-v1',
        ['scripts/verify-runtime.mjs'],
        {
          environment
        }
      );

      expect(spec.commandContext).toMatchObject({ attemptConfigAuthority: true });
      expect(
        Object.keys(spec.env)
          .filter((key) => key.toLowerCase().startsWith('npm_config_'))
          .sort()
      ).toEqual(['NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_USERCONFIG']);
    }
  );

  it.each(NPM_LIFECYCLE_ALIASES)(
    'admits the verified GitHub Actions npm lifecycle projection for active alias %s',
    (event) => {
      const environment = verifiedNpmLifecycleEnvironment({
        event,
        githubActions: true,
        includeLowercaseUserconfig: false
      });
      const spec = resolveCommandProfile(
        'node-script-standard-v1',
        ['scripts/verify-runtime.mjs'],
        {
          environment
        }
      );

      expect(spec.env).toMatchObject({ CI: 'true', GITHUB_ACTIONS: 'true' });
      expect(spec.commandContext).toMatchObject({ attemptConfigAuthority: true });
      expect(
        Object.keys(spec.env)
          .filter((key) => key.toLowerCase().startsWith('npm_config_'))
          .sort()
      ).toEqual(['NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_USERCONFIG']);
    }
  );

  it('retains the local user-agent projection with exact CI=1 notifier suppression', () => {
    const environment = verifiedNpmLifecycleEnvironment({ extra: { CI: '1' } });
    const spec = resolveCommandProfile('css-selector-v1', ['src/options/**/*.css'], {
      environment
    });

    expect(environment.npm_config_user_agent).not.toContain(' ci/');
    expect(spec.env).toMatchObject({ CI: '1' });
    expect(spec.commandContext).toMatchObject({ attemptConfigAuthority: true });
  });

  it.each(VERIFIED_NPM_LIFECYCLE_CONFIG_KEYS)(
    'rejects a value-mismatched verified npm lifecycle field %s',
    (key) => {
      const environment = verifiedNpmLifecycleEnvironment();
      environment[key] = `${environment[key]}-mismatch`;
      expect(() =>
        resolveCommandProfile('npm-script-quick-v1', ['audit:ci-workflow:check'], {
          environment
        })
      ).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
    }
  );

  it.each([
    [
      'local suffix injection',
      false,
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_user_agent = `${environment.npm_config_user_agent} ci/github-actions`;
      }
    ],
    [
      'GitHub suffix omission',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_user_agent = environment.npm_config_user_agent?.replace(
          ' ci/github-actions',
          ''
        );
      }
    ],
    [
      'GitHub provider suffix mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_user_agent = environment.npm_config_user_agent?.replace(
          'ci/github-actions',
          'ci/gitlab-ci'
        );
      }
    ],
    [
      'GitHub suffix case mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_user_agent = environment.npm_config_user_agent?.replace(
          'ci/github-actions',
          'ci/GitHub-Actions'
        );
      }
    ],
    [
      'missing CI flag',
      true,
      (environment: NodeJS.ProcessEnv) => {
        delete environment.CI;
      }
    ],
    [
      'missing GitHub Actions flag',
      true,
      (environment: NodeJS.ProcessEnv) => {
        delete environment.GITHUB_ACTIONS;
      }
    ],
    [
      'CI value mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.CI = '1';
      }
    ],
    [
      'GitHub Actions value mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.GITHUB_ACTIONS = '1';
      }
    ],
    [
      'CI value case mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.CI = 'TRUE';
      }
    ],
    [
      'GitHub Actions value case mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.GITHUB_ACTIONS = 'TRUE';
      }
    ],
    [
      'CI key case mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.ci = environment.CI;
        delete environment.CI;
      }
    ],
    [
      'GitHub Actions key case mutation',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.github_actions = environment.GITHUB_ACTIONS;
        delete environment.GITHUB_ACTIONS;
      }
    ],
    [
      'unsupported local provider',
      false,
      (environment: NodeJS.ProcessEnv) => {
        environment.CI = 'true';
        environment.GITLAB_CI = 'true';
        environment.npm_config_user_agent = `${environment.npm_config_user_agent} ci/gitlab-ci`;
      }
    ],
    [
      'additional GitHub Actions provider',
      true,
      (environment: NodeJS.ProcessEnv) => {
        environment.CIRCLECI = 'true';
      }
    ],
    [
      'non-provider CI=true local projection',
      false,
      (environment: NodeJS.ProcessEnv) => {
        environment.CI = 'true';
      }
    ],
    [
      'GitHub Actions flag without CI',
      false,
      (environment: NodeJS.ProcessEnv) => {
        environment.GITHUB_ACTIONS = 'true';
        environment.npm_config_user_agent = `${environment.npm_config_user_agent} ci/github-actions`;
      }
    ]
  ] as Array<[string, boolean, (environment: NodeJS.ProcessEnv) => void]>)(
    'rejects npm lifecycle CI authority mutation %s',
    (_label, githubActions, mutate) => {
      const environment = verifiedNpmLifecycleEnvironment({ githubActions });
      mutate(environment);
      expect(() =>
        resolveCommandProfile('css-selector-v1', ['src/options/**/*.css'], {
          environment
        })
      ).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
    }
  );

  it.each([
    [
      'registry',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_registry = 'https://registry.invalid/';
      }
    ],
    [
      'proxy',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_proxy = 'http://127.0.0.1:8080';
      }
    ],
    [
      'certificate',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_cafile = join(tmpdir(), 'forbidden-ca.pem');
      }
    ],
    [
      'script-shell',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_script_shell = '/bin/sh';
      }
    ],
    [
      'loader',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_node_options = '--loader=forbidden-loader';
      }
    ],
    [
      'credential',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config__authToken = 'forbidden-token';
      }
    ],
    [
      'case-spoofed projection',
      (environment: NodeJS.ProcessEnv) => {
        environment.NPM_CONFIG_PREFIX = environment.npm_config_prefix;
        delete environment.npm_config_prefix;
      }
    ],
    [
      'extra npm config',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_color = 'false';
      }
    ],
    [
      'incomplete projection',
      (environment: NodeJS.ProcessEnv) => {
        delete environment.npm_config_cache;
      }
    ],
    [
      'swapped uppercase config pair',
      (environment: NodeJS.ProcessEnv) => {
        const userconfig = environment.NPM_CONFIG_USERCONFIG;
        environment.NPM_CONFIG_USERCONFIG = environment.NPM_CONFIG_GLOBALCONFIG;
        environment.NPM_CONFIG_GLOBALCONFIG = userconfig;
      }
    ],
    [
      'missing uppercase config pair member',
      (environment: NodeJS.ProcessEnv) => {
        delete environment.NPM_CONFIG_GLOBALCONFIG;
      }
    ],
    [
      'mismatched lowercase config projection',
      (environment: NodeJS.ProcessEnv) => {
        environment.npm_config_userconfig = environment.NPM_CONFIG_GLOBALCONFIG;
      }
    ]
  ] as Array<[string, (environment: NodeJS.ProcessEnv) => void]>)(
    'rejects forbidden npm lifecycle authority class %s',
    (_label, mutate) => {
      const environment = verifiedNpmLifecycleEnvironment();
      mutate(environment);
      expect(() =>
        resolveCommandProfile('npm-script-quick-v1', ['audit:ci-workflow:check'], {
          environment
        })
      ).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
    }
  );

  it('accepts npm canonical omission of lowercase userconfig and revalidates configs at start', () => {
    const environment = verifiedNpmLifecycleEnvironment({ includeLowercaseUserconfig: false });
    const userconfig = environment.NPM_CONFIG_USERCONFIG;
    const spec = resolveCommandProfile('npm-script-quick-v1', ['audit:ci-workflow:check'], {
      environment
    });

    if (typeof userconfig !== 'string') throw new Error('TEST_NPM_CONFIG_INVALID');
    writeFileSync(userconfig, 'late-poison');
    expect(() =>
      startBoundedCommand(
        { profileId: 'npm-script-quick-v1', arguments: ['audit:ci-workflow:check'] },
        { resolveProfile: () => spec }
      )
    ).toThrow('NPM_CONFIG_IDENTITY_INVALID');
  });

  it('preserves only current public GA config for the four release build profiles', () => {
    const root = realpathSync(temporaryRoot());
    installAttemptConfigs(root);
    const browsersPath = join(root, 'playwright-browsers');
    mkdirSync(browsersPath, { mode: 0o700 });
    chmodSync(browsersPath, 0o700);
    const gaEnvironment = {
      ZENDIO_GA_MEASUREMENT_ID: 'G-BOUNDARY-UNIT-TEST',
      ZENDIO_GA_TRANSPORT_MODE: 'proxy',
      ZENDIO_GA_PROXY_ENDPOINT: 'https://ga-proxy.unit.test/collect'
    };
    const environment = cleanEnvironment({
      ZENDIO_LOCAL_ATTEMPT_ROOT: root,
      NPM_CONFIG_USERCONFIG: join(root, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(root, 'install/npm-globalconfig'),
      ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: root,
      PLAYWRIGHT_BROWSERS_PATH: browsersPath,
      ...gaEnvironment
    });
    const originalEnvironment = { ...environment };
    const cases: Array<[CommandBoundaryProfileId, string[]]> = [
      ['release-runtime-check-v1', ['--check', '--config-mode', 'standalone-synthetic']],
      [
        'isolated-build-v1',
        [
          '--run-isolated-build',
          '--config-mode',
          'standalone-synthetic',
          '--browser',
          'chrome',
          '--dist-dir',
          join(root, 'isolated-dist'),
          '--temp-dir',
          join(root, 'isolated-temp')
        ]
      ],
      [
        'chrome-prepare-v1',
        [
          '--config-mode',
          'standalone-synthetic',
          '--attempt-root',
          root,
          '--dist-dir',
          join(root, 'chrome-dist'),
          '--release-dir',
          join(root, 'chrome-release'),
          '--result-json',
          join(root, 'chrome-result.json')
        ]
      ],
      [
        'firefox-prepare-v1',
        [
          '--config-mode',
          'standalone-synthetic',
          '--transport-mode',
          'local-private-v1',
          '--attempt-root',
          root,
          '--dist-dir',
          join(root, 'firefox-dist'),
          '--release-dir',
          join(root, 'firefox-release'),
          '--result-json',
          join(root, 'firefox-result.json')
        ]
      ]
    ];

    for (const [profileId, args] of cases) {
      const profile = resolveCommandProfile(profileId, args, { environment });
      expect(profile.env).toMatchObject(gaEnvironment);
      expect(
        Object.keys(profile.env)
          .filter((key) => key.includes('_GA_'))
          .sort()
      ).toEqual(Object.keys(gaEnvironment).sort());
      expect(environment).toEqual(originalEnvironment);
      expect(() =>
        resolveCommandProfile(profileId, args, {
          environment: { ...environment, HTTPS_PROXY: 'https://unrelated-proxy.unit.test' }
        })
      ).toThrow('ENVIRONMENT_FORBIDDEN');
      expect(() =>
        resolveCommandProfile(profileId, args, {
          environment: {
            ...environment,
            AIIINOB_GA_PROXY_ENDPOINT: 'https://legacy-proxy.unit.test/collect'
          }
        })
      ).toThrow('ENVIRONMENT_FORBIDDEN');
    }
  });

  it('keeps the actions token and Chrome/Firefox credentials exclusive to their fixed profiles', () => {
    const fixedFileOperation = () => resolve('tests/fixtures/bounded-command/child.mjs');
    const chrome = releaseAttemptFixture('chrome', 'publish');
    const chromeManifest = join(chrome.attemptRoot, 'manifest.json');
    const chromeState = join(chrome.attemptRoot, 'store-state/chrome/publish-state.json');
    const chromeEnvironment = {
      ...chrome.environment,
      CWS_CLIENT_ID: 'client',
      CWS_CLIENT_SECRET: 'secret',
      CWS_EXTENSION_ID: 'extension',
      CWS_PUBLISHER_ID: 'publisher',
      CWS_REFRESH_TOKEN: 'refresh',
      ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: 'a'.repeat(64)
    };
    const chromeProfile = resolveCommandProfile(
      'chrome-publish-v1',
      [
        '--publish',
        '--artifact-manifest',
        chromeManifest,
        '--state-file',
        chromeState,
        '--transport-mode',
        'github-artifact-v1'
      ],
      {
        environment: chromeEnvironment,
        operations: { fixedTrackedFileOperation: fixedFileOperation }
      }
    );
    expect(
      Object.keys(chromeProfile.env)
        .filter((key) => key.startsWith('CWS_'))
        .sort()
    ).toEqual([
      'CWS_CLIENT_ID',
      'CWS_CLIENT_SECRET',
      'CWS_EXTENSION_ID',
      'CWS_PUBLISHER_ID',
      'CWS_REFRESH_TOKEN'
    ]);
    expect(chromeProfile.env).not.toHaveProperty('ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256');
    expect(chromeProfile.env).not.toHaveProperty('WEB_EXT_API_KEY');
    expect(() =>
      resolveCommandProfile(
        'chrome-publish-v1',
        [
          '--publish',
          '--artifact-manifest',
          chromeManifest,
          '--state-file',
          chromeState,
          '--transport-mode',
          'github-artifact-v1'
        ],
        {
          environment: {
            ...chromeEnvironment,
            ZENDIO_GA_PROXY_ENDPOINT: 'https://ga-proxy.unit.test/collect'
          },
          operations: { fixedTrackedFileOperation: fixedFileOperation }
        }
      )
    ).toThrow('ENVIRONMENT_FORBIDDEN');

    expect(() =>
      resolveCommandProfile(
        'chrome-verify-v1',
        ['--manifest', chromeManifest, '--transport-mode', 'github-artifact-v1'],
        {
          environment: chromeEnvironment,
          operations: { fixedTrackedFileOperation: fixedFileOperation }
        }
      )
    ).toThrow('STORE_CREDENTIAL_FORBIDDEN');

    const firefox = releaseAttemptFixture('firefox', 'submit');
    const firefoxProfile = resolveCommandProfile(
      'firefox-submit-v1',
      [
        '--artifact-manifest',
        join(firefox.attemptRoot, 'manifest.json'),
        '--transport-mode',
        'github-artifact-v1',
        '--submission-state-file',
        join(firefox.attemptRoot, 'store-state/firefox/submission-state.json'),
        '--saved-upload-uuid-path',
        join(firefox.attemptRoot, 'store-state/firefox/web-ext-upload/upload-uuid.json'),
        '--channel',
        'listed'
      ],
      {
        environment: {
          ...firefox.environment,
          WEB_EXT_API_KEY: 'key',
          WEB_EXT_API_SECRET: 'secret',
          ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: 'b'.repeat(64)
        },
        operations: { fixedTrackedFileOperation: fixedFileOperation }
      }
    );
    expect(firefoxProfile.env).toMatchObject({
      WEB_EXT_API_KEY: 'key',
      WEB_EXT_API_SECRET: 'secret'
    });
    expect(firefoxProfile.env).not.toHaveProperty('CWS_CLIENT_ID');

    const prepare = releaseAttemptFixture('chrome', 'prepare');
    const provenance = resolveCommandProfile(
      'release-provenance-v1',
      [
        'scripts/utils/releaseCiProvenance.mjs',
        '--prepare-authorization',
        '--expected-sha',
        'c'.repeat(40),
        '--required-jobs-source',
        'scripts/config/releaseRequiredCiJobs.mjs',
        '--authorization-record',
        join(prepare.attemptRoot, 'authorization.json')
      ],
      {
        environment: { ...prepare.environment, GITHUB_TOKEN: 'actions-token' },
        operations: { fixedTrackedFileOperation: fixedFileOperation }
      }
    );
    expect(provenance.env).toMatchObject({ GITHUB_TOKEN: 'actions-token' });
    expect(provenance.env).not.toHaveProperty('CWS_CLIENT_SECRET');
    expect(() =>
      resolveCommandProfile(
        'release-provenance-v1',
        ['scripts/utils/releaseArtifactManifest.mjs', '--validate-upload-artifact-id', '1'],
        {
          environment: { ...prepare.environment, GITHUB_TOKEN: 'actions-token' },
          operations: { fixedTrackedFileOperation: fixedFileOperation }
        }
      )
    ).toThrow('RELEASE_TOKEN_FORBIDDEN');
  });

  it('owns the seven release action-output keys without caller-selected output names', async () => {
    const fixture = releaseAttemptFixture('chrome', 'prepare');
    const manifest = join(fixture.attemptRoot, 'manifest.json');
    const zip = join(fixture.attemptRoot, 'release.zip');
    const resultPath = join(fixture.attemptRoot, 'result.json');
    writeFileSync(manifest, 'manifest-bytes', { mode: 0o600 });
    writeFileSync(zip, 'zip-bytes', { mode: 0o600 });
    writeFileSync(resultPath, canonicalJsonBytes({ manifestPath: manifest, zipPath: zip }), {
      mode: 0o600
    });

    const metadata = await runBoundedCommand(
      {
        profileId: 'release-job-outputs-v1',
        arguments: ['--browser', 'chrome', '--result-json', resultPath]
      },
      { environment: fixture.environment }
    );
    expect(metadata.ok).toBe(true);
    expect(
      readFileSync(fixture.output, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('=')[0])
    ).toEqual([
      'release_sha',
      'release_tree',
      'package_sha256',
      'lock_sha256',
      'release_manifest_sha256'
    ]);
    const selected = await runBoundedCommand(
      {
        profileId: 'release-result-field-v1',
        arguments: ['--browser', 'chrome', '--result-json', resultPath, '--field', 'zipPath']
      },
      { environment: fixture.environment }
    );
    expect(selected).toMatchObject({ ok: true, terminalReason: 'success' });
    expect(selected.output.stdout.text).toBe(zip);

    const actionCases: [string, string, string][] = [
      ['--validate-upload-artifact-id', '123', 'artifact_id=123\n'],
      [
        '--normalize-upload-artifact-digest',
        'a'.repeat(64),
        `artifact_digest=sha256:${'a'.repeat(64)}\n`
      ]
    ];
    for (const [mode, raw, expected] of actionCases) {
      const actionFixture = releaseAttemptFixture('chrome', 'prepare');
      const args = ['scripts/utils/releaseArtifactManifest.mjs', mode, raw];
      writeFileSync(actionFixture.output, expected, { flag: 'a' });
      const result = await runBoundedCommand(
        { profileId: 'release-provenance-v1', arguments: args },
        {
          environment: actionFixture.environment,
          resolveProfile(profileId, profileArgs) {
            const resolved = resolveCommandProfile('release-provenance-v1', profileArgs, {
              environment: actionFixture.environment,
              operations: {
                fixedTrackedFileOperation: () => resolve('tests/fixtures/bounded-command/child.mjs')
              }
            });
            return {
              ...resolved,
              argv: [resolve('tests/fixtures/bounded-command/child.mjs'), 'success']
            };
          }
        }
      );
      expect(result.ok).toBe(true);
      expect(readFileSync(actionFixture.output, 'utf8')).toBe(expected);
    }
  });

  it('publishes verification receipts, initializes isolated store state, and blocks cross-store use', async () => {
    const fixture = releaseAttemptFixture('chrome', 'publish');
    const manifest = join(fixture.attemptRoot, 'download/manifest.json');
    mkdirSync(join(fixture.attemptRoot, 'download'), { mode: 0o700 });
    writeFileSync(manifest, 'verified-manifest', { mode: 0o600 });
    const expectedManifestSha256 = sha256(manifest);
    const verifyEnvironment = {
      ...fixture.environment,
      ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: expectedManifestSha256
    };
    const leaf = resolveCommandProfile('fixture-v1', ['success'], {
      environment: cleanEnvironment()
    });
    const verification = await runBoundedCommand(
      {
        profileId: 'chrome-verify-v1',
        arguments: ['--manifest', manifest, '--transport-mode', 'github-artifact-v1']
      },
      {
        environment: verifyEnvironment,
        resolveProfile: () => ({
          ...leaf,
          profileId: 'chrome-verify-v1',
          env: verifyEnvironment,
          commandContext: {
            attemptRoot: fixture.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: manifest,
            expectedManifestSha256
          }
        })
      }
    );
    expect(verification.ok).toBe(true);

    const initialized = await runBoundedCommand(
      { profileId: 'release-state-init-v1', arguments: ['--browser', 'chrome'] },
      { environment: fixture.environment }
    );
    const statePath = join(fixture.attemptRoot, 'store-state/chrome/publish-state.json');
    expect(initialized.ok).toBe(true);
    expect(existsSync(statePath)).toBe(true);

    const checked = await runBoundedCommand(
      { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
      { environment: fixture.environment }
    );
    expect(checked).toMatchObject({ ok: true, terminalReason: 'success' });
    expect(checked.output.stdout.text).toContain('"browser":"chrome"');

    const storeLeaf = {
      ...leaf,
      profileId: 'chrome-publish-v1',
      env: fixture.environment,
      commandContext: {
        attemptRoot: fixture.attemptRoot,
        browser: 'chrome',
        statePath,
        manifestPath: manifest,
        expectedManifestSha256
      }
    };
    await expect(
      startBoundedCommand(
        { profileId: 'chrome-publish-v1', arguments: [] },
        {
          resolveProfile: () => storeLeaf,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(statePath, {
              outcome: 'success',
              started: 'publish',
              completed: 'publish'
            });
          })
        }
      ).completion
    ).resolves.toMatchObject({ ok: true });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: fixture.environment }
      )
    ).resolves.toMatchObject({ ok: true });
    for (const commandContext of [
      { ...storeLeaf.commandContext, manifestPath: join(fixture.attemptRoot, 'other.json') },
      { ...storeLeaf.commandContext, expectedManifestSha256: '0'.repeat(64) }
    ]) {
      expect(() =>
        startBoundedCommand(
          { profileId: 'chrome-publish-v1', arguments: [] },
          { resolveProfile: () => ({ ...storeLeaf, commandContext }) }
        )
      ).toThrow();
    }
    writeFileSync(manifest, 'tampered-after-state-init');
    expect(() =>
      startBoundedCommand(
        { profileId: 'chrome-publish-v1', arguments: [] },
        { resolveProfile: () => storeLeaf }
      )
    ).toThrow('ARTIFACT_RECEIPT_MANIFEST_INVALID');

    expect(() =>
      startBoundedCommand(
        { profileId: 'firefox-submit-v1', arguments: [] },
        {
          resolveProfile: () => ({
            ...leaf,
            profileId: 'firefox-submit-v1',
            commandContext: {
              attemptRoot: fixture.attemptRoot,
              browser: 'firefox',
              statePath: join(fixture.attemptRoot, 'store-state/firefox/submission-state.json')
            }
          })
        }
      )
    ).toThrow();

    const failedFixture = releaseAttemptFixture('chrome', 'publish');
    const failedManifest = join(failedFixture.attemptRoot, 'manifest.json');
    writeFileSync(failedManifest, 'failed-manifest', { mode: 0o600 });
    const failedLeaf = resolveCommandProfile('fixture-v1', ['exit', '7'], {
      environment: cleanEnvironment()
    });
    const failed = await runBoundedCommand(
      { profileId: 'chrome-verify-v1', arguments: [] },
      {
        environment: failedFixture.environment,
        resolveProfile: () => ({
          ...failedLeaf,
          profileId: 'chrome-verify-v1',
          commandContext: {
            attemptRoot: failedFixture.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: failedManifest,
            expectedManifestSha256: sha256(failedManifest)
          }
        })
      }
    );
    expect(failed.ok).toBe(false);
    expect(
      existsSync(join(failedFixture.attemptRoot, 'receipts/chrome-artifact-verification.json'))
    ).toBe(false);

    const racedFixture = releaseAttemptFixture('chrome', 'publish');
    const racedManifest = join(racedFixture.attemptRoot, 'manifest.json');
    writeFileSync(racedManifest, 'raced-manifest', { mode: 0o600 });
    const racedDigest = sha256(racedManifest);
    const racedVerification = await runBoundedCommand(
      { profileId: 'chrome-verify-v1', arguments: [] },
      {
        environment: racedFixture.environment,
        resolveProfile: () => ({
          ...leaf,
          profileId: 'chrome-verify-v1',
          env: racedFixture.environment,
          commandContext: {
            attemptRoot: racedFixture.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: racedManifest,
            expectedManifestSha256: racedDigest
          }
        })
      }
    );
    expect(racedVerification.ok).toBe(true);
    const foreign = realpathSync(temporaryRoot());
    symlinkSync(foreign, join(racedFixture.attemptRoot, 'store-state'));
    const raced = await runBoundedCommand(
      { profileId: 'release-state-init-v1', arguments: ['--browser', 'chrome'] },
      { environment: racedFixture.environment }
    );
    expect(raced).toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_ROOT_PREEXISTS' });
  });

  it('rejects verifier swap/restore, parent symlinks, stale identity, and rebound state tampering', async () => {
    const leaf = resolveCommandProfile('fixture-v1', ['delay', '80'], {
      environment: cleanEnvironment()
    });
    const swapped = releaseAttemptFixture('chrome', 'publish');
    const swappedParent = join(swapped.attemptRoot, 'download');
    mkdirSync(swappedParent, { mode: 0o700 });
    const swappedManifest = join(swappedParent, 'manifest.json');
    const replacement = join(swappedParent, 'replacement.json');
    const held = join(swappedParent, 'held.json');
    writeFileSync(swappedManifest, 'stable-manifest', { mode: 0o600 });
    writeFileSync(replacement, 'stable-manifest', { mode: 0o600 });
    const swappedDigest = sha256(swappedManifest);
    const pending = runBoundedCommand(
      { profileId: 'chrome-verify-v1', arguments: [] },
      {
        environment: swapped.environment,
        resolveProfile: () => ({
          ...leaf,
          profileId: 'chrome-verify-v1',
          env: swapped.environment,
          commandContext: {
            attemptRoot: swapped.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: swappedManifest,
            expectedManifestSha256: swappedDigest
          }
        })
      }
    );
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    renameSync(swappedManifest, held);
    renameSync(replacement, swappedManifest);
    renameSync(swappedManifest, replacement);
    renameSync(held, swappedManifest);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      terminalReason: 'RELEASE_MANIFEST_CHANGED'
    });

    const linked = releaseAttemptFixture('chrome', 'publish');
    const foreign = realpathSync(temporaryRoot());
    const foreignManifest = join(foreign, 'manifest.json');
    writeFileSync(foreignManifest, 'linked-manifest', { mode: 0o600 });
    symlinkSync(foreign, join(linked.attemptRoot, 'download'));
    await expect(
      runBoundedCommand(
        { profileId: 'chrome-verify-v1', arguments: [] },
        {
          environment: linked.environment,
          resolveProfile: () => ({
            ...leaf,
            profileId: 'chrome-verify-v1',
            env: linked.environment,
            commandContext: {
              attemptRoot: linked.attemptRoot,
              browser: 'chrome',
              transport: 'github-artifact-v1',
              manifestPath: join(linked.attemptRoot, 'download/manifest.json'),
              expectedManifestSha256: sha256(foreignManifest)
            }
          })
        }
      )
    ).rejects.toThrow('RELEASE_PATH_PARENT_INVALID');

    async function initializedFixture() {
      const fixture = releaseAttemptFixture('chrome', 'publish');
      const manifest = join(fixture.attemptRoot, 'manifest.json');
      writeFileSync(manifest, 'bound-manifest', { mode: 0o600 });
      const expectedManifestSha256 = sha256(manifest);
      const verification = await runBoundedCommand(
        { profileId: 'chrome-verify-v1', arguments: [] },
        {
          environment: fixture.environment,
          resolveProfile: () => ({
            ...resolveCommandProfile('fixture-v1', ['success'], {
              environment: cleanEnvironment()
            }),
            profileId: 'chrome-verify-v1',
            env: fixture.environment,
            commandContext: {
              attemptRoot: fixture.attemptRoot,
              browser: 'chrome',
              transport: 'github-artifact-v1',
              manifestPath: manifest,
              expectedManifestSha256
            }
          })
        }
      );
      if (!verification.ok) throw new Error('TEST_VERIFICATION_FAILED');
      const initialized = await runBoundedCommand(
        { profileId: 'release-state-init-v1', arguments: ['--browser', 'chrome'] },
        { environment: fixture.environment }
      );
      if (!initialized.ok) throw new Error('TEST_STATE_INIT_FAILED');
      return { fixture, manifest };
    }

    const stale = await initializedFixture();
    rewriteCanonicalOwnedJson(
      join(stale.fixture.attemptRoot, 'receipts/chrome-artifact-verification.json'),
      (value) => {
        value.releaseSha = '0'.repeat(40);
      }
    );
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: stale.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false, terminalReason: 'ARTIFACT_RECEIPT_INVALID' });

    const tampered = await initializedFixture();
    const statePath = join(tampered.fixture.attemptRoot, 'store-state/chrome/publish-state.json');
    const bindingPath = join(tampered.fixture.attemptRoot, 'receipts/chrome-state-binding.json');
    rewriteCanonicalOwnedJson(statePath, (value) => {
      value.stage = 'tampered';
    });
    rewriteCanonicalOwnedJson(bindingPath, (value) => {
      value.stateSha256 = sha256(statePath);
      value.stateSize = String(lstatSync(statePath).size);
    });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: tampered.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_TERMINAL_INVALID' });
  });

  const terminalCases: Array<{
    browser: 'chrome' | 'firefox';
    childSuccess: boolean;
    terminal: Parameters<typeof writeStoreTerminalState>[1];
  }> = [
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: { outcome: 'pre-mutation-failure' }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: { outcome: 'unknown-submission-state', started: 'upload' }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'upload',
        completed: 'upload'
      }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'publish',
        completed: 'upload'
      }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'publish',
        completed: 'publish'
      }
    },
    {
      browser: 'chrome',
      childSuccess: true,
      terminal: { outcome: 'success', started: 'publish', completed: 'publish' }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: { outcome: 'pre-mutation-failure' }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: { outcome: 'unknown-submission-state', started: 'upload' }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'upload',
        completed: 'upload'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'version-submit',
        completed: 'upload'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'version-submit',
        completed: 'version-submit'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'source-patch',
        completed: 'version-submit'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'source-patch',
        completed: 'source-patch'
      }
    },
    {
      browser: 'firefox',
      childSuccess: true,
      terminal: {
        outcome: 'success',
        started: 'source-patch',
        completed: 'source-patch'
      }
    }
  ];

  it.each(terminalCases)('reseals terminal case before completion is visible (%j)', async (row) => {
    const initialized = await initializedStoreFixture(row.browser);
    const beforeBinding = bindingAuthorityFields(initialized.bindingPath);
    const spec = storeLeafSpec(initialized, row.childSuccess);
    const result = await startBoundedCommand(
      { profileId: spec.profileId, arguments: [] },
      {
        resolveProfile: () => spec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(initialized.statePath, row.terminal);
        })
      }
    ).completion;
    expect(result, JSON.stringify(row)).toMatchObject({ ok: row.childSuccess });
    const bindingBeforeCheck = readFileSync(initialized.bindingPath);
    const checked = await runBoundedCommand(
      { profileId: 'release-state-check-v1', arguments: ['--browser', row.browser] },
      { environment: initialized.fixture.environment }
    );
    expect(checked.ok).toBe(true);
    expect(readFileSync(initialized.bindingPath)).toEqual(bindingBeforeCheck);
    const afterBinding = readFileSync(initialized.bindingPath, 'utf8');
    expect(bindingAuthorityFields(initialized.bindingPath)).toBe(beforeBinding);
    expect(afterBinding).toContain(`"stateSha256":"${sha256(initialized.statePath)}"`);
  });

  it('enforces closed browser-specific store identity and exact listed/unlisted terminal evidence', async () => {
    const invalidRows: Array<{
      browser: 'chrome' | 'firefox';
      mutate: (value: Record<string, RequestValue>) => void;
    }> = [
      { browser: 'chrome', mutate: (value) => delete value.archiveSha256 },
      { browser: 'chrome', mutate: (value) => (value.WEB_EXT_API_SECRET = 'forbidden') },
      { browser: 'firefox', mutate: (value) => (value.itemId = 'cross-browser') },
      { browser: 'firefox', mutate: (value) => (value.terminalResult = 'unlisted') }
    ];
    for (const row of invalidRows) {
      const initialized = await initializedStoreFixture(row.browser);
      const spec = storeLeafSpec(initialized, true);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'success',
              started: row.browser === 'chrome' ? 'publish' : 'source-patch',
              completed: row.browser === 'chrome' ? 'publish' : 'source-patch'
            });
            rewriteCanonicalOwnedJson(initialized.statePath, row.mutate);
          })
        }
      ).completion;
      expect(result.ok, row.browser).toBe(false);
    }

    const unlisted = await initializedStoreFixture('firefox');
    const unlistedSpec = storeLeafSpec(unlisted, true);
    const unlistedResult = await startBoundedCommand(
      { profileId: unlistedSpec.profileId, arguments: [] },
      {
        resolveProfile: () => unlistedSpec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(unlisted.statePath, {
            outcome: 'success',
            started: 'source-patch',
            completed: 'source-patch',
            channel: 'unlisted',
            signedXpiSha256: 'f'.repeat(64)
          });
        })
      }
    ).completion;
    expect(unlistedResult.ok).toBe(true);
    expect(JSON.parse(readFileSync(unlisted.statePath, 'utf8'))).toMatchObject({
      channel: 'unlisted',
      terminalResult: 'unlisted',
      signedXpiSha256: 'f'.repeat(64)
    });
  });

  it.each(UUID_FAILURE_MODES)(
    'accepts real adapter upload-completed unknown evidence after UUID %s failure',
    async (failureMode) => {
      const initialized = await initializedStoreFixture('firefox');
      const artifact = await createFirefoxSubmissionBinding(initialized.fixture.attemptRoot);
      const spec = pendingFirefoxStoreLeafSpec(initialized);
      const handle = startBoundedCommand(
        { profileId: 'firefox-submit-v1', arguments: [] },
        { resolveProfile: () => spec }
      );
      const events: string[] = [];
      const metadata = Object.freeze({ channel: 'listed', id: artifact.binding.geckoId });
      const mutationJournal = {
        beforeMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`before:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.channel = 'listed';
            value.geckoId = artifact.binding.geckoId;
            value.xpiSha256 = sha256(artifact.xpiPath);
            value.sourceArchiveSha256 = sha256(artifact.sourceArchivePath);
            value.lastStartedOperation = operation;
            value.stage = `${operation}-started`;
          });
          return Promise.resolve();
        }),
        afterMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`after:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.lastCompletedOperation = operation;
            value.stage = `${operation}-completed`;
          });
          return Promise.resolve();
        }),
        mutationInvoked: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`invoked:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.outcome = 'unknown-submission-state';
            value.mutationInvoked = true;
            value.retrySafe = false;
            value.errorCode = 'UNKNOWN_SUBMISSION_STATE';
            value.recovery = 'reconcile';
          });
          return Promise.resolve();
        })
      };
      const uuidParent = dirname(initialized.uuidPath);
      const fetchMock = vi.fn((url: URL, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? 'GET';
        if (method === 'POST' && url.pathname.endsWith('/addons/upload/')) {
          events.push('request:upload');
          return Promise.resolve(
            new Response(JSON.stringify({ uuid: 'upload-uuid' }), { status: 200 })
          );
        }
        if (method === 'GET' && url.pathname.endsWith('/addons/upload/upload-uuid/')) {
          events.push('request:validation');
          if (failureMode === 'pre-publication') chmodSync(uuidParent, 0o500);
          if (failureMode === 'malformed')
            return Promise.resolve(new Response('{', { status: 200 }));
          return Promise.resolve(
            new Response(
              JSON.stringify({
                processed: failureMode !== 'timeout',
                valid: failureMode !== 'timeout',
                uuid: failureMode === 'mismatch' ? 'different-uuid' : 'upload-uuid',
                validation: { errors: 0 }
              }),
              { status: 200 }
            )
          );
        }
        throw new Error(`unexpected:${method}:${url.href}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      if (failureMode === 'timeout') vi.useFakeTimers();
      const submission = submitVerifiedFirefoxXpi({
        binding: artifact.binding,
        transportMode: 'local-private-v1',
        channel: 'listed',
        id: artifact.binding.geckoId,
        amoBaseUrl: FIREFOX_AMO_API_BASE_URL,
        submissionSource: artifact.sourceArchivePath,
        savedUploadUuidPath: initialized.uuidPath,
        downloadDir: join(dirname(initialized.statePath), 'downloads'),
        credentials: { apiKey: 'key', apiSecret: 'secret' },
        mutationJournal
      });
      const rejection = expect(submission).rejects.toMatchObject({
        code: 'unknown-submission-state',
        retrySafe: false
      });
      if (failureMode === 'timeout') {
        await vi.waitFor(() => expect(events).toContain('request:validation'));
        await vi.advanceTimersByTimeAsync(FIREFOX_SUBMISSION_LIMITS.validationTotalMs);
      }
      await rejection;
      if (failureMode === 'timeout') vi.useRealTimers();
      chmodSync(uuidParent, 0o700);
      expect(events.slice(0, 5)).toEqual([
        'before:upload',
        'request:upload',
        'invoked:upload',
        'after:upload',
        'request:validation'
      ]);
      expect(events.filter((event) => event === 'request:validation')).toHaveLength(
        failureMode === 'timeout' ? FIREFOX_SUBMISSION_LIMITS.validationAttempts : 1
      );
      expect(events.filter((event) => event.startsWith('before:'))).toEqual(['before:upload']);
      expect(metadata).toEqual({ channel: 'listed', id: artifact.binding.geckoId });
      expect(existsSync(initialized.uuidPath)).toBe(false);
      expect(handle.cancel('cancelled')).toBe(true);
      await expect(handle.completion).resolves.toMatchObject({
        ok: false,
        terminalReason: 'cancelled'
      });
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true, terminalReason: 'success' });
    }
  );

  it.each(UUID_OPTIONAL_EVIDENCE)(
    'accepts upload-completed unknown state with %s correlated UUID evidence',
    async (uuidEvidence) => {
      const initialized = await initializedStoreFixture('firefox');
      const spec = storeLeafSpec(initialized, false);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'unknown-submission-state',
              started: 'upload',
              completed: 'upload',
              uuidEvidence
            });
          })
        }
      ).completion;
      expect(result).toMatchObject({ ok: false, terminalReason: 'nonzero' });
      expect(existsSync(initialized.uuidPath)).toBe(uuidEvidence === 'present');
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true });
    }
  );

  it.each(FIREFOX_CHANNELS)(
    'reseals real adapter %s success only with matching durable UUID and terminal evidence',
    async (channel) => {
      const initialized = await initializedStoreFixture('firefox');
      const artifact = await createFirefoxSubmissionBinding(initialized.fixture.attemptRoot);
      const spec = pendingFirefoxStoreLeafSpec(initialized, '500');
      const handle = startBoundedCommand(
        { profileId: 'firefox-submit-v1', arguments: [] },
        { resolveProfile: () => spec }
      );
      const events: string[] = [];
      const mutationJournal = {
        beforeMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`before:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.channel = channel;
            value.geckoId = artifact.binding.geckoId;
            value.xpiSha256 = sha256(artifact.xpiPath);
            value.sourceArchiveSha256 = sha256(artifact.sourceArchivePath);
            if (operation !== 'upload') value.uploadUuidSha256 = sha256(initialized.uuidPath);
            value.lastStartedOperation = operation;
            value.stage = `${operation}-started`;
          });
          return Promise.resolve();
        }),
        afterMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`after:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.lastCompletedOperation = operation;
            value.stage = `${operation}-completed`;
          });
          return Promise.resolve();
        }),
        mutationInvoked: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`invoked:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.outcome = 'unknown-submission-state';
            value.mutationInvoked = true;
            value.retrySafe = false;
            value.errorCode = 'UNKNOWN_SUBMISSION_STATE';
            value.recovery = 'reconcile';
          });
          return Promise.resolve();
        })
      };
      const signedBytes = readFileSync(artifact.xpiPath);
      const signedDigest = createHash('sha256').update(signedBytes).digest('hex');
      const fetchMock = vi.fn((url: URL, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? 'GET';
        if (method === 'POST' && url.pathname.endsWith('/addons/upload/')) {
          events.push('request:upload');
          return Promise.resolve(
            new Response(JSON.stringify({ uuid: 'upload-uuid' }), { status: 200 })
          );
        }
        if (method === 'GET' && url.pathname.endsWith('/addons/upload/upload-uuid/')) {
          events.push('request:validation');
          return Promise.resolve(
            new Response(
              JSON.stringify({
                processed: true,
                valid: true,
                uuid: 'upload-uuid',
                validation: { errors: 0 }
              }),
              { status: 200 }
            )
          );
        }
        if (method === 'PUT') {
          events.push('request:version-submit');
          return Promise.resolve(
            new Response(
              JSON.stringify({ version: { id: 42, edit_url: 'https://example.test/edit' } }),
              { status: 200 }
            )
          );
        }
        if (method === 'PATCH') {
          events.push('request:source-patch');
          return Promise.resolve(new Response('{}', { status: 200 }));
        }
        if (method === 'GET' && url.pathname.endsWith('/versions/42/')) {
          events.push('request:approval');
          return Promise.resolve(
            new Response(
              JSON.stringify({
                file: {
                  status: 'public',
                  hash: `sha256:${signedDigest}`,
                  url: 'https://addons.mozilla.org/firefox/downloads/file/7/signed.xpi'
                }
              }),
              { status: 200 }
            )
          );
        }
        if (method === 'GET' && url.pathname === '/firefox/downloads/file/7/signed.xpi') {
          events.push('request:signed-xpi');
          return Promise.resolve(new Response(signedBytes, { status: 200 }));
        }
        throw new Error(`unexpected:${method}:${url.href}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        submitVerifiedFirefoxXpi({
          binding: artifact.binding,
          transportMode: 'local-private-v1',
          channel,
          id: artifact.binding.geckoId,
          amoBaseUrl: FIREFOX_AMO_API_BASE_URL,
          submissionSource: artifact.sourceArchivePath,
          savedUploadUuidPath: initialized.uuidPath,
          downloadDir: join(dirname(initialized.statePath), 'downloads'),
          credentials: { apiKey: 'key', apiSecret: 'secret' },
          mutationJournal
        })
      ).resolves.toEqual(
        channel === 'listed'
          ? { id: artifact.binding.geckoId }
          : {
              id: artifact.binding.geckoId,
              downloadedFiles: ['signed.xpi'],
              signedXpiSha256: signedDigest
            }
      );
      rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
        value.outcome = 'success';
        value.errorCode = null;
        value.recovery = 'none';
        value.terminalResult = channel;
        value.signedXpiSha256 = channel === 'unlisted' ? signedDigest : null;
      });
      await expect(handle.completion).resolves.toMatchObject({
        ok: true,
        terminalReason: 'success'
      });
      expect(events.slice(0, 13)).toEqual([
        'before:upload',
        'request:upload',
        'invoked:upload',
        'after:upload',
        'request:validation',
        'before:version-submit',
        'request:version-submit',
        'invoked:version-submit',
        'after:version-submit',
        'before:source-patch',
        'request:source-patch',
        'invoked:source-patch',
        'after:source-patch'
      ]);
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true });
    }
  );

  it('rejects every UUID state/file correlation mismatch and any later prefix without evidence', async () => {
    const rows: Array<{
      name: string;
      terminal: Parameters<typeof writeStoreTerminalState>[1];
      mutate?: (initialized: Awaited<ReturnType<typeof initializedStoreFixture>>) => void;
      childSuccess?: boolean;
    }> = [
      {
        name: 'upload-started-present',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          uuidEvidence: 'present'
        }
      },
      {
        name: 'upload-completed-null-present',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload',
          uuidEvidence: 'absent'
        },
        mutate: (initialized) => publishFirefoxUuidEvidence(initialized.statePath)
      },
      {
        name: 'upload-completed-digest-absent',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => rmSync(initialized.uuidPath)
      },
      {
        name: 'wrong-digest',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) =>
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = '0'.repeat(64);
          })
      },
      {
        name: 'wrong-channel',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const bytes = canonicalJsonBytes({
            channel: 'unlisted',
            uploadUuid: 'upload-uuid',
            xpiCrcHash: 'e'.repeat(64)
          });
          writeFileSync(initialized.uuidPath, bytes);
          chmodSync(initialized.uuidPath, 0o600);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = createHash('sha256').update(bytes).digest('hex');
          });
        }
      },
      {
        name: 'noncanonical-evidence',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const bytes = Buffer.from(
            `${JSON.stringify({ channel: 'listed', uploadUuid: 'upload-uuid', xpiCrcHash: 'e'.repeat(64) })}\n`
          );
          writeFileSync(initialized.uuidPath, bytes);
          chmodSync(initialized.uuidPath, 0o600);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = createHash('sha256').update(bytes).digest('hex');
          });
        }
      },
      {
        name: 'extra-secret-field',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const bytes = canonicalJsonBytes({
            apiSecret: 'forbidden',
            channel: 'listed',
            uploadUuid: 'upload-uuid',
            xpiCrcHash: 'e'.repeat(64)
          });
          writeFileSync(initialized.uuidPath, bytes);
          chmodSync(initialized.uuidPath, 0o600);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = createHash('sha256').update(bytes).digest('hex');
          });
        }
      },
      {
        name: 'wrong-mode',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => chmodSync(initialized.uuidPath, 0o644)
      },
      {
        name: 'linked-evidence',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => linkSync(initialized.uuidPath, `${initialized.uuidPath}.alias`)
      },
      {
        name: 'symlink-replacement',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const target = `${initialized.uuidPath}.replacement`;
          writeFileSync(target, readFileSync(initialized.uuidPath), { mode: 0o600 });
          rmSync(initialized.uuidPath);
          symlinkSync(target, initialized.uuidPath);
        }
      },
      {
        name: 'version-started-without-evidence',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'version-submit',
          completed: 'upload',
          uuidEvidence: 'absent'
        }
      },
      {
        name: 'success-without-evidence',
        terminal: {
          outcome: 'success',
          started: 'source-patch',
          completed: 'source-patch',
          uuidEvidence: 'absent'
        },
        childSuccess: true
      }
    ];

    for (const row of rows) {
      const initialized = await initializedStoreFixture('firefox');
      const spec = storeLeafSpec(initialized, row.childSuccess ?? false);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, row.terminal);
            row.mutate?.(initialized);
          })
        }
      ).completion;
      expect(result.ok, row.name).toBe(false);
      expect(result.terminalReason, row.name).toMatch(/UUID|RELEASE_JSON/u);
    }

    const preflight = await initializedStoreFixture('firefox');
    const published = publishFirefoxUuidEvidence(preflight.statePath);
    rewriteCanonicalOwnedJson(preflight.statePath, (value) => {
      value.uploadUuidSha256 = published.sha256;
    });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
        { environment: preflight.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false, terminalReason: 'FIREFOX_UUID_EVIDENCE_INVALID' });
  });

  it.each(UUID_RACES)(
    'release-state-check rejects UUID %s after binding publication',
    async (race) => {
      const initialized = await initializedStoreFixture('firefox');
      const uuidEvidence = race === 'appearance' ? 'absent' : 'present';
      const spec = storeLeafSpec(initialized, false);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'unknown-submission-state',
              started: 'upload',
              completed: 'upload',
              uuidEvidence
            });
          })
        }
      ).completion;
      expect(result).toMatchObject({ ok: false, terminalReason: 'nonzero' });

      if (race === 'appearance') publishFirefoxUuidEvidence(initialized.statePath);
      else if (race === 'disappearance') rmSync(initialized.uuidPath);
      else if (race === 'replacement') {
        const bytes = canonicalJsonBytes({
          channel: 'listed',
          uploadUuid: 'replacement-uuid',
          xpiCrcHash: 'e'.repeat(64)
        });
        writeFileSync(initialized.uuidPath, bytes);
        chmodSync(initialized.uuidPath, 0o600);
      } else {
        writeFileSync(initialized.uuidPath, '{}\n');
        chmodSync(initialized.uuidPath, 0o600);
      }

      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: false });
    }
  );

  it.each(UUID_RACES)('binding reseal rejects close-boundary UUID %s races', async (race) => {
    const initialized = await initializedStoreFixture('firefox');
    const uuidEvidence = race === 'appearance' ? 'absent' : 'present';
    const spec = storeLeafSpec(initialized, false);
    const result = await startBoundedCommand(
      { profileId: spec.profileId, arguments: [] },
      {
        resolveProfile: () => spec,
        spawnOperation: spawnAfter(
          () => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'unknown-submission-state',
              started: 'upload',
              completed: 'upload',
              uuidEvidence
            });
          },
          () => {
            if (race === 'appearance') publishFirefoxUuidEvidence(initialized.statePath);
            else if (race === 'disappearance') rmSync(initialized.uuidPath);
            else if (race === 'replacement') {
              const bytes = canonicalJsonBytes({
                channel: 'listed',
                uploadUuid: 'replacement-uuid',
                xpiCrcHash: 'e'.repeat(64)
              });
              writeFileSync(initialized.uuidPath, bytes);
              chmodSync(initialized.uuidPath, 0o600);
            } else {
              writeFileSync(initialized.uuidPath, '{}\n');
              chmodSync(initialized.uuidPath, 0o600);
            }
          }
        )
      }
    ).completion;
    expect(result.ok).toBe(false);
    expect(result.terminalReason).toMatch(/UUID|RELEASE_JSON/u);
  });

  it('rejects unrefreshed, reordered, cross-browser, result-mismatched, and CAS-drift states', async () => {
    const invalidCases: Array<{
      browser: 'chrome' | 'firefox';
      childSuccess: boolean;
      terminal?: Parameters<typeof writeStoreTerminalState>[1];
    }> = [
      {
        browser: 'chrome',
        childSuccess: false,
        terminal: { outcome: 'unknown-submission-state', started: 'publish' }
      },
      {
        browser: 'firefox',
        childSuccess: false,
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'source-patch'
        }
      },
      {
        browser: 'chrome',
        childSuccess: false,
        terminal: { outcome: 'unknown-submission-state', started: 'version-submit' }
      },
      {
        browser: 'chrome',
        childSuccess: false,
        terminal: { outcome: 'success', started: 'publish', completed: 'publish' }
      },
      {
        browser: 'chrome',
        childSuccess: true,
        terminal: { outcome: 'unknown-submission-state', started: 'upload' }
      },
      {
        browser: 'firefox',
        childSuccess: true,
        terminal: { outcome: 'pre-mutation-failure' }
      },
      { browser: 'chrome', childSuccess: false }
    ];
    for (const row of invalidCases) {
      const initialized = await initializedStoreFixture(row.browser);
      const bindingBefore = readFileSync(initialized.bindingPath);
      const spec = storeLeafSpec(initialized, row.childSuccess);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            if (row.terminal) writeStoreTerminalState(initialized.statePath, row.terminal);
          })
        }
      ).completion;
      expect(result.ok).toBe(false);
      expect(readFileSync(initialized.bindingPath), JSON.stringify(row)).toEqual(bindingBefore);
      if (row.terminal) {
        const checked = await runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', row.browser] },
          { environment: initialized.fixture.environment }
        );
        expect(checked.ok).toBe(false);
      }
    }

    const unrefreshed = await initializedStoreFixture('chrome');
    writeStoreTerminalState(unrefreshed.statePath, {
      outcome: 'success',
      started: 'publish',
      completed: 'publish'
    });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: unrefreshed.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_BINDING_INVALID' });

    const bindingDrift = await initializedStoreFixture('chrome');
    const driftSpec = storeLeafSpec(bindingDrift, true);
    const driftResult = await startBoundedCommand(
      { profileId: driftSpec.profileId, arguments: [] },
      {
        resolveProfile: () => driftSpec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(bindingDrift.statePath, {
            outcome: 'success',
            started: 'publish',
            completed: 'publish'
          });
          rewriteCanonicalOwnedJson(bindingDrift.bindingPath, (value) => {
            value.stateSha256 = '0'.repeat(64);
          });
        })
      }
    ).completion;
    expect(driftResult).toMatchObject({
      ok: false,
      terminalReason: 'RELEASE_STATE_BINDING_CAS_MISMATCH'
    });

    const casBlocked = await initializedStoreFixture('chrome');
    const casSpec = storeLeafSpec(casBlocked, true);
    const casResult = await startBoundedCommand(
      { profileId: casSpec.profileId, arguments: [] },
      {
        resolveProfile: () => casSpec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(casBlocked.statePath, {
            outcome: 'success',
            started: 'publish',
            completed: 'publish'
          });
          writeFileSync(`${casBlocked.bindingPath}.next`, 'occupied', { mode: 0o600 });
        })
      }
    ).completion;
    expect(casResult.ok).toBe(false);

    const lateMutation = await initializedStoreFixture('chrome');
    const lateSpec = storeLeafSpec(lateMutation, true);
    const lateResult = await startBoundedCommand(
      { profileId: lateSpec.profileId, arguments: [] },
      {
        resolveProfile: () => lateSpec,
        spawnOperation: spawnAfter(
          () => {
            writeStoreTerminalState(lateMutation.statePath, {
              outcome: 'success',
              started: 'publish',
              completed: 'publish'
            });
          },
          () => {
            rewriteCanonicalOwnedJson(lateMutation.statePath, (value) => {
              value.manifestSha256 = '0'.repeat(64);
            });
          }
        )
      }
    ).completion;
    expect(lateResult.ok).toBe(false);

    const rebound = await initializedStoreFixture('chrome');
    const reboundSpec = storeLeafSpec(rebound, true);
    await startBoundedCommand(
      { profileId: reboundSpec.profileId, arguments: [] },
      {
        resolveProfile: () => reboundSpec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(rebound.statePath, {
            outcome: 'success',
            started: 'publish',
            completed: 'publish'
          });
        })
      }
    ).completion;
    const beforeTamper = lstatSync(rebound.statePath);
    rewriteCanonicalOwnedJson(rebound.statePath, (value) => {
      value.manifestSha256 = `${String(value.manifestSha256).slice(0, -1)}0`;
    });
    const afterTamper = lstatSync(rebound.statePath);
    expect({ inode: afterTamper.ino, size: afterTamper.size }).toEqual({
      inode: beforeTamper.ino,
      size: beforeTamper.size
    });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: rebound.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false });

    const replaced = await initializedStoreFixture('chrome');
    const replacement = join(dirname(replaced.statePath), 'replacement.json');
    writeFileSync(replacement, readFileSync(replaced.statePath), { mode: 0o600 });
    chmodSync(replacement, 0o600);
    renameSync(replacement, replaced.statePath);
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: replaced.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_BINDING_INVALID' });
  });

  it('binds both Firefox Playwright phases to one fresh current-job root and owner configs', () => {
    const fixture = firefoxPlaywrightPhaseFixture();
    const host = resolveCommandProfile(
      'playwright-host-deps-platform-v1',
      ['firefox-with-host-deps'],
      { environment: fixture.phaseEnvironment }
    );
    const browser = resolveCommandProfile(
      'playwright-browser-install-v1',
      ['firefox-with-host-deps'],
      { environment: fixture.phaseEnvironment }
    );

    expect(host.argv.slice(-2)).toEqual(['install-deps', 'firefox']);
    expect(host).toMatchObject({ platformOwned: true, detached: false });
    expect(host.limits.activeMs).toBeNull();
    expect(browser.argv.slice(-2)).toEqual(['install', 'firefox']);
    expect(browser).toMatchObject({
      platformOwned: false,
      detached: process.platform !== 'win32'
    });
    expect(browser.limits).toBe(COMMAND_LIMITS.browserInstall);
    expect(host.executable).toBe(process.execPath);
    expect(browser.executable).toBe(process.execPath);
    expect(browser.env).toMatchObject({
      NPM_CONFIG_USERCONFIG: fixture.userconfig,
      NPM_CONFIG_GLOBALCONFIG: fixture.globalconfig,
      PLAYWRIGHT_BROWSERS_PATH: fixture.browsersPath,
      ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: fixture.attemptRoot
    });
    expect(browser.commandContext).toMatchObject({
      firefoxExecutionClass: 'release',
      attemptRoot: fixture.attemptRoot,
      browsersPath: fixture.browsersPath,
      userconfig: fixture.userconfig,
      globalconfig: fixture.globalconfig,
      browserRootState: 'empty'
    });
    expect(lstatSync(fixture.browsersPath).mode & 0o777).toBe(0o700);
    expect(readdirSync(fixture.browsersPath)).toEqual([]);

    const ordinary = ciInstallFixture('browser-v1', '60');
    const ordinaryInstall = resolveCommandProfile('github-ci-install-v1', [], {
      environment: ordinary.environment,
      operations: ordinary.operations
    });
    const ordinaryRoot = ordinaryInstall.commandContext?.attemptRoot;
    if (typeof ordinaryRoot !== 'string') throw new Error('TEST_ATTEMPT_ROOT_INVALID');
    const ordinaryEnvironment: NodeJS.ProcessEnv = {
      ...ordinary.environment,
      NPM_CONFIG_USERCONFIG: join(ordinaryRoot, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(ordinaryRoot, 'install/npm-globalconfig'),
      PLAYWRIGHT_BROWSERS_PATH: join(ordinaryRoot, 'browsers')
    };
    delete ordinaryEnvironment.ZENDIO_JOB_CLASS;
    delete ordinaryEnvironment.ZENDIO_JOB_TIMEOUT_MINUTES;
    const ordinaryHost = resolveCommandProfile(
      'playwright-host-deps-platform-v1',
      ['firefox-with-host-deps'],
      { environment: ordinaryEnvironment }
    );
    expect(ordinaryHost.commandContext).toMatchObject({
      firefoxExecutionClass: 'ordinary-ci',
      browsersPath: join(ordinaryRoot, 'browsers'),
      browserRootState: 'absent'
    });
    expect(ordinaryHost.env).not.toHaveProperty('ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT');
  });

  it('rejects missing, foreign, swapped, reused, and late-mutated Firefox phase paths', () => {
    const mutations = [
      (fixture: ReturnType<typeof firefoxPlaywrightPhaseFixture>) => {
        const environment: NodeJS.ProcessEnv = { ...fixture.phaseEnvironment };
        delete environment.NPM_CONFIG_USERCONFIG;
        return environment;
      },
      (fixture: ReturnType<typeof firefoxPlaywrightPhaseFixture>) => ({
        ...fixture.phaseEnvironment,
        NPM_CONFIG_USERCONFIG: fixture.globalconfig,
        NPM_CONFIG_GLOBALCONFIG: fixture.userconfig
      }),
      (fixture: ReturnType<typeof firefoxPlaywrightPhaseFixture>) => ({
        ...fixture.phaseEnvironment,
        PLAYWRIGHT_BROWSERS_PATH: join(realpathSync(temporaryRoot()), 'browsers')
      }),
      (fixture: ReturnType<typeof firefoxPlaywrightPhaseFixture>) => ({
        ...fixture.phaseEnvironment,
        PLAYWRIGHT_BROWSERS_PATH: join(fixture.attemptRoot, 'browsers')
      }),
      (fixture: ReturnType<typeof firefoxPlaywrightPhaseFixture>) => ({
        ...fixture.phaseEnvironment,
        ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: realpathSync(temporaryRoot())
      })
    ];
    for (const mutate of mutations) {
      const fixture = firefoxPlaywrightPhaseFixture();
      expect(() =>
        resolveCommandProfile('playwright-host-deps-platform-v1', ['firefox-with-host-deps'], {
          environment: mutate(fixture)
        })
      ).toThrow();
    }

    const wrongMode = firefoxPlaywrightPhaseFixture();
    chmodSync(wrongMode.userconfig, 0o644);
    expect(() =>
      resolveCommandProfile('playwright-host-deps-platform-v1', ['firefox-with-host-deps'], {
        environment: wrongMode.phaseEnvironment
      })
    ).toThrow('NPM_CONFIG_IDENTITY_INVALID');

    const reused = firefoxPlaywrightPhaseFixture();
    mkdirSync(reused.browsersPath, { mode: 0o700 });
    expect(() =>
      resolveCommandProfile('playwright-host-deps-platform-v1', ['firefox-with-host-deps'], {
        environment: reused.phaseEnvironment
      })
    ).toThrow('PLAYWRIGHT_BROWSER_ROOT_REUSED');

    const raced = firefoxPlaywrightPhaseFixture();
    const profile = resolveCommandProfile(
      'playwright-browser-install-v1',
      ['firefox-with-host-deps'],
      { environment: raced.phaseEnvironment }
    );
    writeFileSync(join(raced.browsersPath, 'foreign'), 'late');
    expect(() =>
      startBoundedCommand(
        { profileId: 'playwright-browser-install-v1', arguments: ['firefox-with-host-deps'] },
        { resolveProfile: () => profile }
      )
    ).toThrow('PLAYWRIGHT_BROWSER_ROOT_INVALID');
  });

  it('binds every Firefox release consumer and isolates the protected verifier class', () => {
    const fixture = firefoxPlaywrightPhaseFixture();
    resolveCommandProfile('playwright-browser-install-v1', ['firefox-with-host-deps'], {
      environment: fixture.phaseEnvironment
    });
    const fixedTrackedFileOperation = () => resolve('tests/fixtures/bounded-command/child.mjs');
    const consumerCases: Array<[CommandBoundaryProfileId, string[]]> = [
      [
        'firefox-prepare-v1',
        [
          '--config-mode',
          'owner-public-vars',
          '--transport-mode',
          'local-private-v1',
          '--attempt-root',
          fixture.attemptRoot,
          '--dist-dir',
          join(fixture.attemptRoot, 'dist'),
          '--release-dir',
          join(fixture.attemptRoot, 'release'),
          '--authorization-record',
          join(fixture.attemptRoot, 'authorization.json'),
          '--result-json',
          join(fixture.attemptRoot, 'result.json')
        ]
      ],
      [
        'firefox-verify-v1',
        [
          '--manifest',
          join(fixture.attemptRoot, 'manifest.json'),
          '--transport-mode',
          'local-private-v1'
        ]
      ],
      [
        'firefox-smoke-v1',
        [
          '--manifest',
          join(fixture.attemptRoot, 'manifest.json'),
          '--transport-mode',
          'local-private-v1',
          '--result-json',
          join(fixture.attemptRoot, 'smoke.json')
        ]
      ]
    ];
    for (const [profileId, args] of consumerCases) {
      const profile = resolveCommandProfile(profileId, args, {
        environment: fixture.phaseEnvironment,
        operations: { fixedTrackedFileOperation }
      });
      expect(profile.env).toMatchObject({
        NPM_CONFIG_USERCONFIG: fixture.userconfig,
        NPM_CONFIG_GLOBALCONFIG: fixture.globalconfig,
        PLAYWRIGHT_BROWSERS_PATH: fixture.browsersPath,
        ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: fixture.attemptRoot
      });
      expect(profile.commandContext).toMatchObject({
        firefoxExecutionClass: 'release',
        browserRootState: 'existing',
        attemptRoot: fixture.attemptRoot,
        browsersPath: fixture.browsersPath
      });
    }

    const protectedFixture = releaseAttemptFixture('firefox', 'submit');
    installAttemptConfigs(protectedFixture.attemptRoot);
    const protectedManifest = join(protectedFixture.attemptRoot, 'manifest.json');
    writeFileSync(protectedManifest, 'protected-manifest', { mode: 0o600 });
    const protectedEnvironment = {
      ...protectedFixture.environment,
      NPM_CONFIG_USERCONFIG: join(protectedFixture.attemptRoot, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(protectedFixture.attemptRoot, 'install/npm-globalconfig'),
      ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: sha256(protectedManifest)
    };
    const protectedProfile = resolveCommandProfile(
      'firefox-verify-v1',
      ['--manifest', protectedManifest, '--transport-mode', 'github-artifact-v1'],
      {
        environment: protectedEnvironment,
        operations: { fixedTrackedFileOperation }
      }
    );
    expect(protectedProfile.commandContext).toMatchObject({
      firefoxExecutionClass: 'protected-verifier',
      browserRootState: 'none',
      browsersPath: null
    });
    expect(protectedProfile.env).not.toHaveProperty('PLAYWRIGHT_BROWSERS_PATH');
    expect(protectedProfile.env).not.toHaveProperty('ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT');
    expect(() =>
      resolveCommandProfile(
        'firefox-verify-v1',
        ['--manifest', protectedManifest, '--transport-mode', 'github-artifact-v1'],
        {
          environment: {
            ...protectedEnvironment,
            PLAYWRIGHT_BROWSERS_PATH: fixture.browsersPath,
            ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: fixture.attemptRoot
          },
          operations: { fixedTrackedFileOperation }
        }
      )
    ).toThrow('PLAYWRIGHT_PROTECTED_VERIFIER_ISOLATION_INVALID');
    const missingProtectedConfig: NodeJS.ProcessEnv = { ...protectedEnvironment };
    delete missingProtectedConfig.NPM_CONFIG_GLOBALCONFIG;
    expect(() =>
      resolveCommandProfile(
        'firefox-verify-v1',
        ['--manifest', protectedManifest, '--transport-mode', 'github-artifact-v1'],
        {
          environment: missingProtectedConfig,
          operations: { fixedTrackedFileOperation }
        }
      )
    ).toThrow('NPM_CONFIG_IDENTITY_INVALID');

    for (const environment of [
      {
        ...fixture.phaseEnvironment,
        PLAYWRIGHT_BROWSERS_PATH: join(fixture.attemptRoot, 'browsers')
      },
      {
        ...fixture.phaseEnvironment,
        NPM_CONFIG_USERCONFIG: fixture.globalconfig,
        NPM_CONFIG_GLOBALCONFIG: fixture.userconfig
      }
    ]) {
      expect(() =>
        resolveCommandProfile('firefox-verify-v1', consumerCases[1][1], {
          environment,
          operations: { fixedTrackedFileOperation }
        })
      ).toThrow();
    }

    const late = resolveCommandProfile('firefox-verify-v1', consumerCases[1][1], {
      environment: fixture.phaseEnvironment,
      operations: { fixedTrackedFileOperation }
    });
    chmodSync(fixture.globalconfig, 0o644);
    expect(() =>
      startBoundedCommand(
        { profileId: 'firefox-verify-v1', arguments: consumerCases[1][1] },
        { resolveProfile: () => late }
      )
    ).toThrow();
  });

  it('admits synthetic Firefox acceptance only through the bootstrapped CI attempt and existing owners', () => {
    const fixture = firefoxAcceptanceFixture();
    const host = resolveCommandProfile(
      'playwright-host-deps-platform-v1',
      ['firefox-with-host-deps'],
      {
        environment: fixture.environment
      }
    );
    expect(host.commandContext).toMatchObject({
      firefoxExecutionClass: 'acceptance-ci',
      attemptRoot: fixture.attemptRoot,
      browsersPath: fixture.browsersPath,
      browserRootState: 'absent'
    });
    const install = resolveCommandProfile(
      'playwright-browser-install-v1',
      ['firefox-with-host-deps'],
      {
        environment: fixture.environment
      }
    );
    expect(install.commandContext?.requiredPhaseReceiptPath).toBe(
      join(fixture.attemptRoot, 'receipts/firefox-playwright-host-deps.json')
    );
    const cases: Array<[CommandBoundaryProfileId, string[]]> = [
      [
        'isolated-build-v1',
        [
          '--run-isolated-build',
          '--config-mode',
          'standalone-synthetic',
          '--browser',
          'firefox',
          '--dist-dir',
          join(fixture.attemptRoot, 'build/dist-firefox'),
          '--temp-dir',
          join(fixture.attemptRoot, 'build/tmp-firefox')
        ]
      ],
      [
        'firefox-geckodriver-provision-v1',
        ['--output-dir', join(fixture.attemptRoot, 'geckodriver')]
      ],
      ['firefox-prepare-v1', fixture.prepareArgs],
      ['firefox-verify-v1', fixture.smokeArgs.slice(0, 4)],
      ['firefox-smoke-v1', fixture.smokeArgs]
    ];
    for (const [profileId, args] of cases) {
      const spec = resolveCommandProfile(profileId, args, { environment: fixture.environment });
      expect(spec.commandContext?.attemptRoot).toBe(fixture.attemptRoot);
      expect(spec.env).not.toHaveProperty('WEB_EXT_API_KEY');
      if (['firefox-prepare-v1', 'firefox-verify-v1', 'firefox-smoke-v1'].includes(profileId)) {
        expect(spec.commandContext).toMatchObject({
          firefoxExecutionClass: 'acceptance-ci',
          requiredPhaseReceiptPath: join(
            fixture.attemptRoot,
            'receipts/firefox-playwright-browser-install.json'
          ),
          sequenceOwner: undefined
        });
        // The real boundary still requires the install receipt before invoking any consumer.
        expect(() =>
          startBoundedCommand({ profileId, arguments: args }, { resolveProfile: () => spec })
        ).toThrow();
      }
    }
  });

  it('rejects foreign jobs, cleared CI, altered stamps, credentials and cross-attempt Firefox CI consumers', () => {
    const fixture = firefoxAcceptanceFixture();
    for (const key of ['WEB_EXT_API_KEY', 'web_ext_api_secret', 'CWS_CLIENT_SECRET']) {
      expect(() =>
        resolveCommandProfile('playwright-host-deps-platform-v1', ['firefox-with-host-deps'], {
          environment: { ...fixture.environment, [key]: 'must-be-rejected' }
        })
      ).toThrow('STORE_CREDENTIAL_FORBIDDEN');
      expect(() =>
        resolveCommandProfile('playwright-browser-install-v1', ['firefox-with-host-deps'], {
          environment: { ...fixture.environment, [key]: 'must-be-rejected' }
        })
      ).toThrow('STORE_CREDENTIAL_FORBIDDEN');
    }
    mkdirSync(fixture.browsersPath, { mode: 0o700 });
    const mutations: NodeJS.ProcessEnv[] = [
      { ...fixture.environment, GITHUB_JOB: 'browser-yaml' },
      { ...fixture.environment, ZENDIO_JOB_CLASS: 'generic-v1' },
      { ...fixture.environment, CI: undefined, GITHUB_ACTIONS: undefined },
      { ...fixture.environment, WEB_EXT_API_KEY: 'must-be-rejected' },
      { ...fixture.environment, WEB_EXT_API_SECRET: 'must-be-rejected' },
      { ...fixture.environment, PLAYWRIGHT_BROWSERS_PATH: join(fixture.runnerTemp, 'shared') },
      { ...fixture.environment, ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: fixture.runnerTemp }
    ];
    for (const environment of mutations) {
      expect(() =>
        resolveCommandProfile('firefox-smoke-v1', fixture.smokeArgs, { environment })
      ).toThrow();
    }
    expect(() =>
      resolveCommandProfile(
        'firefox-smoke-v1',
        [
          '--manifest',
          join(fixture.runnerTemp, 'foreign/manifest.json'),
          ...fixture.smokeArgs.slice(2)
        ],
        { environment: fixture.environment }
      )
    ).toThrow('RELEASE_PATH_OUTSIDE_ATTEMPT');
    const stamp = join(fixture.runnerTemp, 'zendio-command-start-123456-2-browser-firefox.receipt');
    writeFileSync(stamp, readFileSync(stamp, 'utf8').replace('browser-firefox', 'browser-yaml'));
    expect(() =>
      resolveCommandProfile('firefox-smoke-v1', fixture.smokeArgs, {
        environment: fixture.environment
      })
    ).toThrow('CI_STAMP_INVALID');
  });

  it('keeps CI synthetic acceptance outside owner configuration and protected store authorization', () => {
    const fixture = firefoxAcceptanceFixture();
    mkdirSync(fixture.browsersPath, { mode: 0o700 });
    const ownerArgs = [...fixture.prepareArgs];
    ownerArgs[1] = 'owner-public-vars';
    ownerArgs.splice(
      -2,
      0,
      '--authorization-record',
      join(fixture.attemptRoot, 'authorization.json')
    );
    expect(() =>
      resolveCommandProfile('firefox-prepare-v1', ownerArgs, { environment: fixture.environment })
    ).toThrow('RELEASE_CONFIG_MODE_INVALID');
    expect(() =>
      resolveCommandProfile(
        'firefox-verify-v1',
        ['--manifest', fixture.smokeArgs[1], '--transport-mode', 'github-artifact-v1'],
        { environment: fixture.environment }
      )
    ).toThrow('RELEASE_JOB_CONTEXT_INVALID');
    expect(() =>
      resolveCommandProfile(
        'release-provenance-v1',
        [
          'scripts/utils/releaseCiProvenance.mjs',
          '--prepare-authorization',
          '--expected-sha',
          'a'.repeat(40),
          '--required-jobs-source',
          'scripts/config/releaseRequiredCiJobs.mjs',
          '--authorization-record',
          join(fixture.attemptRoot, 'authorization.json')
        ],
        { environment: fixture.environment }
      )
    ).toThrow('RELEASE_JOB_CONTEXT_INVALID');
    expect(() =>
      resolveCommandProfile(
        'firefox-submit-v1',
        [
          '--artifact-manifest',
          fixture.smokeArgs[1],
          '--transport-mode',
          'github-artifact-v1',
          '--submission-state-file',
          join(fixture.attemptRoot, 'store-state/firefox/submission-state.json'),
          '--saved-upload-uuid-path',
          join(fixture.attemptRoot, 'store-state/firefox/web-ext-upload/upload-uuid.json'),
          '--channel',
          'listed'
        ],
        { environment: fixture.environment }
      )
    ).toThrow('RELEASE_JOB_CONTEXT_INVALID');
  });

  it('publishes immutable same-attempt Firefox phase receipts and requires them before consumers', async () => {
    const fixture = firefoxPlaywrightPhaseFixture();
    const leaf = resolveCommandProfile('fixture-v1', ['success'], {
      environment: cleanEnvironment()
    });
    const host = resolveCommandProfile(
      'playwright-host-deps-platform-v1',
      ['firefox-with-host-deps'],
      { environment: fixture.phaseEnvironment }
    );
    await expect(
      runBoundedCommand(
        { profileId: 'playwright-host-deps-platform-v1', arguments: ['firefox-with-host-deps'] },
        {
          environment: fixture.phaseEnvironment,
          resolveProfile: () => ({
            ...leaf,
            profileId: 'playwright-host-deps-platform-v1',
            env: host.env,
            commandContext: host.commandContext
          })
        }
      )
    ).resolves.toMatchObject({ ok: true });

    const browser = resolveCommandProfile(
      'playwright-browser-install-v1',
      ['firefox-with-host-deps'],
      { environment: fixture.phaseEnvironment }
    );
    await expect(
      runBoundedCommand(
        { profileId: 'playwright-browser-install-v1', arguments: ['firefox-with-host-deps'] },
        {
          environment: fixture.phaseEnvironment,
          resolveProfile: () => ({
            ...leaf,
            profileId: 'playwright-browser-install-v1',
            env: browser.env,
            commandContext: browser.commandContext
          }),
          spawnOperation: spawnAfter(() => {
            writeFileSync(join(fixture.browsersPath, 'installed-browser'), 'verified');
          })
        }
      )
    ).resolves.toMatchObject({ ok: true });

    const consumer = resolveCommandProfile(
      'firefox-verify-v1',
      [
        '--manifest',
        join(fixture.attemptRoot, 'release/manifest.json'),
        '--transport-mode',
        'local-private-v1'
      ],
      {
        environment: fixture.phaseEnvironment,
        operations: {
          fixedTrackedFileOperation: () => resolve('tests/fixtures/bounded-command/child.mjs')
        }
      }
    );
    await expect(
      runBoundedCommand(
        { profileId: 'firefox-verify-v1', arguments: [] },
        {
          environment: fixture.phaseEnvironment,
          resolveProfile: () => ({
            ...leaf,
            profileId: 'firefox-verify-v1',
            env: consumer.env,
            commandContext: consumer.commandContext
          })
        }
      )
    ).resolves.toMatchObject({ ok: true });

    const missing = firefoxPlaywrightPhaseFixture();
    mkdirSync(missing.browsersPath, { mode: 0o700 });
    const missingConsumer = resolveCommandProfile(
      'firefox-verify-v1',
      [
        '--manifest',
        join(missing.attemptRoot, 'release/manifest.json'),
        '--transport-mode',
        'local-private-v1'
      ],
      {
        environment: missing.phaseEnvironment,
        operations: {
          fixedTrackedFileOperation: () => resolve('tests/fixtures/bounded-command/child.mjs')
        }
      }
    );
    expect(() =>
      startBoundedCommand(
        { profileId: 'firefox-verify-v1', arguments: [] },
        {
          environment: missing.phaseEnvironment,
          resolveProfile: () => ({
            ...leaf,
            profileId: 'firefox-verify-v1',
            env: missingConsumer.env,
            commandContext: missingConsumer.commandContext
          })
        }
      )
    ).toThrow();
  });

  it('keeps the local-private Firefox consumer reachable without inventing a CI phase receipt', async () => {
    const root = realpathSync(temporaryRoot());
    installAttemptConfigs(root);
    const browsersPath = join(root, 'playwright-browsers');
    mkdirSync(browsersPath, { mode: 0o700 });
    writeFileSync(join(browsersPath, 'installed-browser'), 'verified');
    const environment = cleanEnvironment({
      NPM_CONFIG_USERCONFIG: join(root, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(root, 'install/npm-globalconfig'),
      ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: root,
      PLAYWRIGHT_BROWSERS_PATH: browsersPath
    });
    const consumer = resolveCommandProfile(
      'firefox-verify-v1',
      ['--manifest', join(root, 'release/manifest.json'), '--transport-mode', 'local-private-v1'],
      {
        environment,
        operations: {
          fixedTrackedFileOperation: () => resolve('tests/fixtures/bounded-command/child.mjs')
        }
      }
    );
    expect(consumer.commandContext).toMatchObject({
      attemptRoot: root,
      firefoxExecutionClass: 'release',
      phaseReceiptPath: undefined
    });
    const leaf = resolveCommandProfile('fixture-v1', ['success'], {
      environment: cleanEnvironment()
    });
    await expect(
      runBoundedCommand(
        { profileId: 'firefox-verify-v1', arguments: [] },
        {
          environment,
          resolveProfile: () => ({
            ...leaf,
            profileId: 'firefox-verify-v1',
            env: consumer.env,
            commandContext: consumer.commandContext
          })
        }
      )
    ).resolves.toMatchObject({ ok: true });
  });

  it('binds the four governed package bins to the accepted lock identities', () => {
    const environment = cleanEnvironment();
    const cases: Array<[CommandBoundaryProfileId, string[]]> = [
      ['vitest-v1', ['run']],
      ['prettier-v1', ['--check', 'package.json']],
      ['lint-staged-hook-v1', []],
      ['husky-provision-v1', []]
    ];
    for (const [profileId, args] of cases) {
      const profile = resolveCommandProfile(profileId, args, { environment });
      expect(profile.executable).toBe(process.execPath);
      expect(profile.argv[0]).toMatch(/^\/.*node_modules\//u);
      expect(profile.shell).toBe(false);
      expect(profile.tty).toBe(false);
      expect(profile.cwd).toBe(resolve('.'));
    }
  });

  it('binds Firefox lint to the locked addons-linter and a contained source directory', () => {
    const attemptRoot = realpathSync(temporaryRoot());
    installAttemptConfigs(attemptRoot);
    const sourceDir = join(attemptRoot, 'firefox-dist');
    mkdirSync(sourceDir, { mode: 0o700 });
    const environment = cleanEnvironment({
      ZENDIO_LOCAL_ATTEMPT_ROOT: attemptRoot,
      NPM_CONFIG_USERCONFIG: join(attemptRoot, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(attemptRoot, 'install/npm-globalconfig')
    });
    const profile = resolveCommandProfile('firefox-addons-lint-v1', [sourceDir], {
      environment
    });

    expect(profile.executable).toBe(process.execPath);
    expect(profile.argv).toEqual([
      resolve('node_modules/addons-linter/bin/addons-linter'),
      '--output=json',
      '--self-hosted',
      '--boring',
      sourceDir
    ]);
    expect(profile.commandContext).toEqual({ sourceDir, firefoxAddonsLint: true });
    expect(profile.env).not.toHaveProperty('WEB_EXT_API_KEY');
    expect(profile.env).not.toHaveProperty('WEB_EXT_API_SECRET');

    for (const invalidArgs of [
      [],
      ['build/other'],
      ['build/dist-firefox', '--warnings-as-errors'],
      ['../outside']
    ]) {
      expect(() =>
        parseManagedCommandInvocationArgv([
          'node',
          'scripts/run-bounded-command.mjs',
          '--profile',
          'firefox-addons-lint-v1',
          '--',
          ...invalidArgs
        ])
      ).toThrow();
    }
  });

  it('constructs a closed environment and rejects hostile ambient authority', () => {
    expect(buildClosedCommandEnvironment(cleanEnvironment({ SECRET_VALUE: 'hidden' }))).toEqual({
      HOME: process.env.HOME ?? tmpdir(),
      TMPDIR: tmpdir(),
      LANG: 'C',
      LC_ALL: 'C',
      TZ: 'UTC',
      PATH: `${resolve(process.execPath, '..')}:/usr/bin:/bin`
    });
  });

  it('strips the exact empty npm lifecycle no-proxy placeholder without admitting proxy authority', () => {
    const environment = verifiedNpmLifecycleEnvironment();
    expect(buildClosedCommandEnvironment(environment)).toEqual({
      HOME: environment.HOME,
      TMPDIR: tmpdir(),
      LANG: 'C',
      LC_ALL: 'C',
      TZ: 'UTC',
      PATH: `${resolve(process.execPath, '..')}:/usr/bin:/bin`
    });
    expect(() =>
      buildClosedCommandEnvironment(
        verifiedNpmLifecycleEnvironment({ extra: { npm_config_noproxy: 'localhost' } })
      )
    ).toThrow('ENVIRONMENT_FORBIDDEN');
    expect(() =>
      buildClosedCommandEnvironment(
        verifiedNpmLifecycleEnvironment({ extra: { NPM_CONFIG_NOPROXY: '' } })
      )
    ).toThrow('ENVIRONMENT_FORBIDDEN');
    expect(() =>
      buildClosedCommandEnvironment(cleanEnvironment({ npm_config_noproxy: '' }))
    ).toThrow('ENVIRONMENT_FORBIDDEN');
  });

  it.each([
    ['HTTP_PROXY', ''],
    ['HTTP_PROXY', 'http://127.0.0.1:8080'],
    ['HTTPS_PROXY', ''],
    ['HTTPS_PROXY', 'http://127.0.0.1:8080'],
    ['npm_config_http_proxy', ''],
    ['npm_config_https_proxy', ''],
    ['npm_config_proxy', ''],
    ['CUSTOM_PROXY_ROUTE', '']
  ])('rejects direct or npm-lifecycle proxy authority %s', (key, value) => {
    expect(() =>
      buildClosedCommandEnvironment(verifiedNpmLifecycleEnvironment({ extra: { [key]: value } }))
    ).toThrow('ENVIRONMENT_FORBIDDEN');
  });

  it.each([
    'NODE_OPTIONS',
    'HUSKY',
    'HTTP_PROXY',
    'NODE_EXTRA_CA_CERTS',
    'CUSTOM_LOADER_PATH',
    'QUALITY_CONCURRENCY',
    'TEST_SHARD_CONCURRENCY',
    'BROWSER_TEST_CONCURRENCY'
  ])('rejects hostile environment key %s', (key) => {
    expect(() => buildClosedCommandEnvironment(cleanEnvironment({ [key]: '' }))).toThrow(
      'ENVIRONMENT_FORBIDDEN'
    );
  });

  it('accepts only canonical private request bytes with the closed two-field schema', () => {
    const root = temporaryRoot();
    writeRequest(root, { arguments: ['success', 'request-ok'], profileId: 'fixture-v1' });
    expect(
      readCanonicalCommandRequest(cleanEnvironment({ ZENDIO_COMMAND_ATTEMPT_ROOT: root }))
    ).toMatchObject({
      profileId: 'fixture-v1',
      arguments: ['success', 'request-ok'],
      root: realpathSync(root)
    });
  });

  it('rejects duplicate, unknown, noncanonical, oversized, wrong-mode, linked, and symlink requests', () => {
    const cases: Array<(root: string) => void> = [
      (root) =>
        writeFileSync(
          join(root, 'command-request.json'),
          '{"arguments":[],"profileId":"fixture-v1","profileId":"fixture-v1"}\n',
          { mode: 0o600 }
        ),
      (root) =>
        writeRequest(root, { arguments: ['success'], extra: true, profileId: 'fixture-v1' }),
      (root) =>
        writeRequest(
          root,
          { profileId: 'fixture-v1', arguments: ['success'] },
          { canonical: false }
        ),
      (root) =>
        writeFileSync(join(root, 'command-request.json'), Buffer.alloc(70 * 1024, 0x20), {
          mode: 0o600
        }),
      (root) =>
        writeRequest(root, { arguments: ['success'], profileId: 'fixture-v1' }, { mode: 0o644 }),
      (root) => {
        const request = writeRequest(root, { arguments: ['success'], profileId: 'fixture-v1' });
        linkSync(request, join(root, 'alias.json'));
      },
      (root) => {
        const target = join(root, 'target.json');
        writeFileSync(
          target,
          canonicalJsonBytes({ arguments: ['success'], profileId: 'fixture-v1' }),
          { mode: 0o600 }
        );
        symlinkSync(target, join(root, 'command-request.json'));
      }
    ];

    for (const prepare of cases) {
      const root = temporaryRoot();
      prepare(root);
      expect(() =>
        readCanonicalCommandRequest(cleanEnvironment({ ZENDIO_COMMAND_ATTEMPT_ROOT: root }))
      ).toThrow();
    }
  });

  it('keeps shell metacharacters literal and rejects response/traversal paths', async () => {
    const root = temporaryRoot();
    const marker = join(root, 'should-not-exist');
    const token = `$(touch ${marker})`;
    const result = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['success', token] },
      { environment: cleanEnvironment() }
    );
    expect(result.ok).toBe(true);
    expect(result.output.stdout.text).toBe(token);
    expect(() =>
      resolveCommandProfile('vitest-v1', ['run', '@args'], { environment: cleanEnvironment() })
    ).toThrow();
    expect(() =>
      resolveCommandProfile('node-script-standard-v1', ['../escape.mjs'], {
        environment: cleanEnvironment()
      })
    ).toThrow();
  });

  it('isolates FD3/4/5 and closes parent FD25 without allocating a TTY', async () => {
    const root = temporaryRoot();
    const descriptors: number[] = [];
    try {
      while ((descriptors.at(-1) ?? -1) < 64) {
        descriptors.push(openSync(join(root, `fd-${descriptors.length}`), 'w'));
      }
      expect(() => fstatSync(25)).not.toThrow();
      const result = await runBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['descriptors'] },
        { environment: cleanEnvironment() }
      );
      expect(result.ok).toBe(true);
      const open = result.output.stdout.text
        .match(/^stdout:([^;]+)/u)?.[1]
        .split(',')
        .map(Number);
      expect(open).toEqual(expect.arrayContaining([0, 1, 2, 3, 4, 5]));
      expect(open).not.toContain(25);
      expect(result.output.stdout.text).toContain('tty:false,false,false,false,false,false');
      expect(result.output.stderr.text).toBe('stderr');
      expect(result.output.fd4.text).toBe('fd4:fd3-input');
      expect(result.output.fd5.text).toBe('fd5');
    } finally {
      for (const fd of descriptors) closeSync(fd);
    }
  });

  it('preserves exact nonzero exit and signal outcomes', async () => {
    const failed = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['exit', '7'] },
      { environment: cleanEnvironment() }
    );
    const signalled = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['signal', 'SIGTERM'] },
      { environment: cleanEnvironment() }
    );
    expect(failed).toMatchObject({
      ok: false,
      terminalReason: 'nonzero',
      exitCode: 7,
      signal: null
    });
    expect(signalled).toMatchObject({
      ok: false,
      terminalReason: 'signal',
      exitCode: null,
      signal: 'SIGTERM'
    });
    expect(Object.isFrozen(failed)).toBe(true);
    expect(Object.isFrozen(failed.output)).toBe(true);
  });

  it('owns timeout, TERM-ignore escalation, held-pipe drain, and output overflow', async () => {
    const environment = cleanEnvironment();
    const timeout = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['delay', '2000'] },
      { environment }
    );
    const ignored = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['ignore-term', '5000'] },
      { environment }
    );
    const held = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['hold-pipe', '5000'] },
      { environment }
    );
    const overflow = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['overflow', 'o', '70000'] },
      { environment }
    );
    expect(timeout).toMatchObject({
      ok: false,
      terminalReason: 'timeout',
      closeObserved: true,
      pipeDrainObserved: true
    });
    expect(ignored.escalation.map((entry) => entry.signal)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(held).toMatchObject({ ok: false, closeObserved: true, pipeDrainObserved: true });
    expect(overflow).toMatchObject({ ok: false, terminalReason: 'output-overflow' });
    expect(overflow.output.stdout).toMatchObject({ bytes: 70000, overflow: true });
  });

  it.skipIf(process.platform === 'win32')(
    'keeps overflow failure and waits for real close and drain after TERM is denied',
    async () => {
      const environment = cleanEnvironment();
      const stdout = new PassThrough();
      const child = new ChildProcess();
      Object.defineProperties(child, {
        pid: { value: 12345 },
        stdout: { value: stdout }
      });
      const signalProcessGroup = vi.fn(() => {
        throw Object.assign(new Error('signal denied'), { code: 'EPERM' });
      });
      const handle = startBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['success'] },
        { environment, spawnOperation: () => child, signalProcessGroup }
      );
      expect(() => stdout.write(Buffer.alloc(70000))).not.toThrow();
      let settled = false;
      void handle.completion.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);

      child.emit('exit', 0, null);
      const drained = new Promise<void>((resolve) => stdout.once('end', resolve));
      stdout.end();
      await drained;
      child.emit('close', 0, null);
      expect(await handle.completion).toMatchObject({
        ok: false,
        terminalReason: 'output-overflow',
        exitCode: 0,
        escalation: [{ signal: 'SIGTERM', delivered: false, errorCode: 'EPERM' }],
        closeObserved: true,
        pipeDrainObserved: true
      });
      expect(signalProcessGroup.mock.calls).toEqual([[-12345, 'SIGTERM']]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'reports a bounded cleanup failure after denied TERM and KILL without pretending to drain',
    async () => {
      const environment = cleanEnvironment();
      const stdout = new PassThrough();
      const child = new ChildProcess();
      Object.defineProperties(child, {
        pid: { value: 12345 },
        stdout: { value: stdout }
      });
      const signalProcessGroup = vi.fn(() => {
        throw Object.assign(new Error('signal denied'), { code: 'EPERM' });
      });
      const spec = resolveCommandProfile('fixture-v1', ['success'], { environment });
      const handle = startBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['success'] },
        {
          environment,
          spawnOperation: () => child,
          signalProcessGroup,
          resolveProfile: () => ({ ...spec, limits: { ...spec.limits, termMs: 1, killMs: 1 } })
        }
      );
      expect(handle.cancel()).toBe(true);
      expect(await handle.completion).toMatchObject({
        ok: false,
        terminalReason: 'cancelled',
        escalation: [
          { signal: 'SIGTERM', delivered: false, errorCode: 'EPERM' },
          { signal: 'SIGKILL', delivered: false, errorCode: 'EPERM' }
        ],
        cleanupTimedOut: true,
        closeObserved: false,
        pipeDrainObserved: false
      });
      expect(stdout.destroyed).toBe(true);
      expect(signalProcessGroup.mock.calls).toEqual([
        [-12345, 'SIGTERM'],
        [-12345, 'SIGKILL']
      ]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'does not reuse a disappeared process group ID for escalation',
    async () => {
      const environment = cleanEnvironment();
      const child = new ChildProcess();
      Object.defineProperty(child, 'pid', { value: 12345 });
      const signalProcessGroup = vi.fn(() => {
        throw Object.assign(new Error('group disappeared'), { code: 'ESRCH' });
      });
      const spec = resolveCommandProfile('fixture-v1', ['success'], { environment });
      const handle = startBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['success'] },
        {
          environment,
          spawnOperation: () => child,
          signalProcessGroup,
          resolveProfile: () => ({ ...spec, limits: { ...spec.limits, termMs: 1, killMs: 1 } })
        }
      );
      expect(handle.cancel()).toBe(true);
      expect(await handle.completion).toMatchObject({
        ok: false,
        escalation: [{ signal: 'SIGTERM', delivered: false }],
        closeObserved: false
      });
      expect(signalProcessGroup.mock.calls).toEqual([[-12345, 'SIGTERM']]);
    }
  );

  it('delegates cancellation to the active runtime guard and waits for real close and drain', async () => {
    const environment = cleanEnvironment();
    const guardSpec = resolveCommandProfile('fixture-v1', ['ignore-term', '5000'], {
      environment
    });
    const leafSpec = resolveCommandProfile('fixture-v1', ['success', 'leaf-must-not-start'], {
      environment
    });
    let signalReady = () => {};
    const guardReady = new Promise<void>((resolveReady) => {
      signalReady = resolveReady;
    });
    const handle = startBoundedCommand(
      { profileId: 'vitest-v1', arguments: ['run'] },
      {
        environment,
        spawnOperation: spawnAfter(
          () => {},
          undefined,
          (child) => {
            let output = '';
            child.stdout?.on('data', (chunk: Buffer) => {
              output += chunk.toString();
              if (output.includes('term-handler-ready\n')) signalReady();
            });
          }
        ),
        resolveProfile(profileId) {
          return {
            ...(profileId === 'vitest-v1' ? leafSpec : guardSpec),
            profileId
          };
        }
      }
    );

    const guardChild = await waitForActiveChild(handle);
    await Promise.race([
      guardReady,
      handle.completion.then(() => {
        throw new Error('TEST_GUARD_EXITED_BEFORE_READY');
      })
    ]);
    expect(handle.cancel('cancelled')).toBe(true);
    const result = await handle.completion;

    expect(guardChild.pid).toBeGreaterThan(1);
    expect(handle.child).toBeNull();
    expect(result).toMatchObject({
      ok: false,
      terminalReason: 'cancelled',
      cancelled: true,
      signal: 'SIGKILL',
      closeObserved: true,
      pipeDrainObserved: true
    });
    expect(result.escalation.map((entry) => entry.signal)).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it.each(['vitest-v1', 'playwright-v1'])(
    'delegates cancellation to the active %s leaf without allowing late success',
    async (profileId) => {
      const environment = cleanEnvironment();
      const guardSpec = resolveCommandProfile('fixture-v1', ['delay', '100'], {
        environment
      });
      const leafSpec = resolveCommandProfile('fixture-v1', ['ignore-term', '5000'], {
        environment
      });
      const handle = startBoundedCommand(
        {
          profileId,
          arguments: profileId === 'vitest-v1' ? ['run'] : ['test']
        },
        {
          environment,
          resolveProfile(resolvedProfileId) {
            return {
              ...(resolvedProfileId === 'node-script-standard-v1' ? guardSpec : leafSpec),
              profileId: resolvedProfileId
            };
          }
        }
      );

      const guardChild = await waitForActiveChild(handle);
      const leafChild = await waitForActiveChild(handle, guardChild);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      expect(handle.cancel('root-deadline')).toBe(true);
      const result = await handle.completion;

      expect(leafChild.pid).not.toBe(guardChild.pid);
      expect(handle.child).toBeNull();
      expect(result).toMatchObject({
        ok: false,
        terminalReason: 'root-deadline',
        cancelled: true,
        closeObserved: true,
        pipeDrainObserved: true
      });
      expect(['SIGTERM', 'SIGKILL']).toContain(result.signal);
      expect(result.escalation[0]).toMatchObject({ signal: 'SIGTERM', delivered: true });
    }
  );

  it('latches cancellation between real sequence phases and prevents later admission', async () => {
    const environment = cleanEnvironment();
    const phaseSpec = resolveCommandProfile('fixture-v1', ['delay', '100'], {
      environment
    });
    const compositeSpec = {
      ...phaseSpec,
      profileId: 'stitch-secondary-v1',
      composite: 'stitch-secondary-v1'
    };
    const resolvedProfiles: string[] = [];
    const handle = startBoundedCommand(
      { profileId: 'stitch-secondary-v1', arguments: [] },
      {
        environment,
        resolveProfile(profileId) {
          resolvedProfiles.push(profileId);
          return profileId === 'stitch-secondary-v1' ? compositeSpec : { ...phaseSpec, profileId };
        }
      }
    );

    const firstPhaseChild = await waitForActiveChild(handle);
    firstPhaseChild.prependOnceListener('close', () => handle.cancel('parent-signal'));
    const result = await handle.completion;

    expect(resolvedProfiles).toEqual(['stitch-secondary-v1', 'node-script-standard-v1']);
    expect(handle.child).toBeNull();
    expect(result).toMatchObject({
      ok: false,
      terminalReason: 'parent-signal',
      cancelled: true,
      closeObserved: true,
      pipeDrainObserved: true
    });
    expect(result.output.stdout.text).toBe('late-success');
  });

  it('reports a synchronous spawn failure without leaking signal listeners', async () => {
    const before = {
      SIGINT: process.listenerCount('SIGINT'),
      SIGTERM: process.listenerCount('SIGTERM')
    };
    const base = resolveCommandProfile('fixture-v1', ['success'], {
      environment: cleanEnvironment()
    });
    const result = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['success'] },
      {
        environment: cleanEnvironment(),
        resolveProfile: () => ({ ...base, executable: '/definitely/missing/zendio-command' })
      }
    );
    expect(result).toMatchObject({ ok: false, terminalReason: 'spawn-error' });
    expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);
    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM);
  });

  it('runs the literal external helper from one canonical request file', () => {
    const root = temporaryRoot();
    writeRequest(root, { arguments: ['success', 'external-ok'], profileId: 'fixture-v1' });
    const result = spawnSync(process.execPath, ['scripts/run-bounded-command.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: cleanEnvironment({ ZENDIO_COMMAND_ATTEMPT_ROOT: root })
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('external-ok');
    expect(result.stderr).toBe('');
  });

  it('publishes CI install outputs only after the bounded child succeeds', async () => {
    const root = temporaryRoot();
    const output = join(root, 'github-output');
    writeFileSync(output, '', { mode: 0o600 });
    chmodSync(output, 0o600);
    const base = resolveCommandProfile('fixture-v1', ['success', 'installed'], {
      environment: cleanEnvironment()
    });
    const result = await runBoundedCommand(
      { profileId: 'github-ci-install-v1', arguments: [] },
      {
        environment: cleanEnvironment(),
        resolveProfile: () => ({
          ...base,
          profileId: 'github-ci-install-v1',
          ciInstallOutputs: {
            path: output,
            lines: ['attempt-root=/private/attempt', 'npm-userconfig=/private/userconfig']
          }
        })
      }
    );

    expect(result.ok).toBe(true);
    expect(readFileSync(output, 'utf8')).toBe(
      'attempt-root=/private/attempt\nnpm-userconfig=/private/userconfig\n'
    );
  });

  it('keeps the tracked hook target on the invariant boundary route', () => {
    expect(readFileSync(resolve('.husky/pre-commit'), 'utf8')).toBe(
      '#!/usr/bin/env sh\nnode scripts/run-bounded-command.mjs --profile lint-staged-hook-v1\n'
    );
  });
});

describe('shared readonly Firefox release toolchain', () => {
  function fixture() {
    const attemptRoot = realpathSync(temporaryRoot());
    installAttemptConfigs(attemptRoot);
    const cache = createSharedFirefoxFixture(realpathSync(temporaryRoot()));
    const environment = {
      HOME: join(attemptRoot, 'home'),
      ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: attemptRoot,
      NPM_CONFIG_USERCONFIG: join(attemptRoot, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(attemptRoot, 'install/npm-globalconfig'),
      PLAYWRIGHT_BROWSERS_PATH: cache.browsersPath
    };
    const input = {
      attemptRoot,
      browsersPath: cache.browsersPath,
      transportMode: 'local-private-v1',
      environment
    };
    return { attemptRoot, cache, environment, input };
  }

  it('admits all three local release consumers with separate writable state and fixed npm configs', () => {
    const row = fixture();
    const cases: Array<[CommandBoundaryProfileId, string[]]> = [
      [
        'firefox-prepare-v1',
        [
          '--config-mode',
          'standalone-synthetic',
          '--transport-mode',
          'local-private-v1',
          '--attempt-root',
          row.attemptRoot,
          '--dist-dir',
          join(row.attemptRoot, 'dist'),
          '--release-dir',
          join(row.attemptRoot, 'release'),
          '--result-json',
          join(row.attemptRoot, 'result.json')
        ]
      ],
      [
        'firefox-verify-v1',
        [
          '--manifest',
          join(row.attemptRoot, 'manifest.json'),
          '--transport-mode',
          'local-private-v1'
        ]
      ],
      [
        'firefox-smoke-v1',
        [
          '--manifest',
          join(row.attemptRoot, 'manifest.json'),
          '--transport-mode',
          'local-private-v1',
          '--result-json',
          join(row.attemptRoot, 'result.json')
        ]
      ]
    ];
    for (const [profileId, args] of cases) {
      const profile = resolveCommandProfile(profileId, args, {
        environment: row.environment,
        operations: row.cache.operations
      });
      expect(profile.env).toMatchObject(row.environment);
      expect(profile.commandContext).toMatchObject({
        browserRootState: 'existing',
        firefoxExecutionClass: 'release',
        browserInput: {
          mode: 'shared-readonly',
          firefoxExecutable: row.cache.firefoxExecutable,
          browserVersion: '150.0.2'
        }
      });
      expect(profile.commandContext?.requiredPhaseReceiptPath).toBeUndefined();
    }
  });

  it.each(['CI', 'ci', 'GITHUB_ACTIONS', 'github_actions'])(
    'rejects caller CI authority %s even when false or empty',
    (key) => {
      const row = fixture();
      for (const value of ['true', 'false', '1', '']) {
        expect(() =>
          resolveFirefoxBrowserInput(
            { ...row.input, environment: { [key]: value } },
            row.cache.operations
          )
        ).toThrow('PLAYWRIGHT_SHARED_CONTEXT_INVALID');
      }
    }
  );

  it('rejects shared input for protected artifact transport and both attempt/cache containment directions', () => {
    const row = fixture();
    expect(() =>
      resolveFirefoxBrowserInput(
        { ...row.input, transportMode: 'github-artifact-v1' },
        row.cache.operations
      )
    ).toThrow('PLAYWRIGHT_SHARED_CONTEXT_INVALID');
    for (const attemptRoot of [
      row.cache.home,
      row.cache.browsersPath,
      join(row.cache.browsersPath, 'attempt')
    ]) {
      expect(() =>
        resolveFirefoxBrowserInput({ ...row.input, attemptRoot }, row.cache.operations)
      ).toThrow('PLAYWRIGHT_SHARED_ROOT_INVALID');
    }
    expect(() =>
      resolveFirefoxBrowserInput(
        { ...row.input, browsersPath: row.attemptRoot },
        row.cache.operations
      )
    ).toThrow('PLAYWRIGHT_SHARED_ROOT_INVALID');
  });

  it.each([
    'missing-marker',
    'nonempty-marker',
    'wrong-revision',
    'script',
    'writable-root',
    'writable-executable',
    'unowned-marker',
    'symlink-root',
    'symlink-executable'
  ])('rejects invalid cache identity: %s', (failure) => {
    const row = fixture();
    if (failure === 'missing-marker') rmSync(row.cache.markerPath);
    if (failure === 'nonempty-marker') writeFileSync(row.cache.markerPath, 'fake');
    if (failure === 'wrong-revision')
      renameSync(row.cache.revisionRoot, `${row.cache.revisionRoot}-wrong`);
    if (failure === 'script') writeFileSync(row.cache.firefoxExecutable, '#!/bin/sh\nexit 0\n');
    if (failure === 'writable-root') chmodSync(row.cache.browsersPath, 0o777);
    if (failure === 'writable-executable') chmodSync(row.cache.firefoxExecutable, 0o777);
    if (failure === 'symlink-root' || failure === 'symlink-executable') {
      const path =
        failure === 'symlink-root' ? row.cache.browsersPath : row.cache.firefoxExecutable;
      renameSync(path, `${path}-target`);
      symlinkSync(`${path}-target`, path);
    }
    const operations = {
      ...row.cache.operations,
      lstatOperation: (path: string) => {
        const stats = lstatSync(path);
        if (failure === 'unowned-marker' && path === row.cache.markerPath)
          Object.defineProperty(stats, 'uid', { value: stats.uid + 1 });
        return stats;
      }
    };
    expect(() => resolveFirefoxBrowserInput(row.input, operations)).toThrow();
  });

  it('rejects changed locked browser descriptors and retains the original executable identity', () => {
    const row = fixture();
    expect(() =>
      resolveFirefoxBrowserInput(row.input, {
        ...row.cache.operations,
        readFileOperation: (path: string) =>
          path.endsWith('/browsers.json')
            ? Buffer.from(
                JSON.stringify({
                  browsers: [{ name: 'firefox', revision: '9999', browserVersion: '999.0' }]
                })
              )
            : readFileSync(path)
      })
    ).toThrow('PLAYWRIGHT_SHARED_REVISION_INVALID');
    const initialInput = resolveFirefoxBrowserInput(row.input, row.cache.operations);
    const changed = readFileSync(row.cache.firefoxExecutable);
    changed[32] = 1;
    writeFileSync(row.cache.firefoxExecutable, changed);
    expect(() =>
      resolveFirefoxBrowserInput({ ...row.input, initialInput }, row.cache.operations)
    ).toThrow('PLAYWRIGHT_SHARED_IDENTITY_CHANGED');
  });

  it.each(['HOME', 'TMPDIR'])(
    'rejects reachable %s cache writes through every public consumer before launch',
    (key) => {
      const row = fixture();
      const alias = join(row.attemptRoot, 'cache-alias');
      const revisionAlias = join(row.attemptRoot, 'revision-alias');
      const danglingAlias = join(row.attemptRoot, 'dangling-cache-alias');
      symlinkSync(row.cache.browsersPath, alias);
      symlinkSync(row.cache.revisionRoot, revisionAlias);
      symlinkSync(join(row.cache.browsersPath, 'not-created'), danglingAlias);
      const targets = [
        row.cache.browsersPath,
        join(row.cache.browsersPath, 'not-created', 'nested'),
        alias,
        join(alias, 'not-created', 'nested'),
        `${revisionAlias}/../not-created`,
        danglingAlias,
        relative(resolve('.'), row.cache.browsersPath)
      ];
      const profiles: CommandBoundaryProfileId[] = [
        'firefox-prepare-v1',
        'firefox-verify-v1',
        'firefox-smoke-v1'
      ];
      const before = readdirSync(row.cache.browsersPath);
      const executableBefore = readFileSync(row.cache.firefoxExecutable);
      for (const profileId of profiles) {
        const args =
          profileId === 'firefox-prepare-v1'
            ? [
                '--config-mode',
                'standalone-synthetic',
                '--transport-mode',
                'local-private-v1',
                '--attempt-root',
                row.attemptRoot,
                '--dist-dir',
                join(row.attemptRoot, 'dist'),
                '--release-dir',
                join(row.attemptRoot, 'release'),
                '--result-json',
                join(row.attemptRoot, 'result.json')
              ]
            : [
                '--manifest',
                join(row.attemptRoot, 'manifest.json'),
                '--transport-mode',
                'local-private-v1',
                ...(profileId === 'firefox-smoke-v1'
                  ? ['--result-json', join(row.attemptRoot, 'result.json')]
                  : [])
              ];
        for (const target of targets) {
          expect(() =>
            resolveCommandProfile(profileId, args, {
              environment: { ...row.environment, [key]: target },
              operations: row.cache.operations
            })
          ).toThrow('PLAYWRIGHT_SHARED_WRITABLE_PATH_INVALID');
        }
        const profile = resolveCommandProfile(profileId, args, {
          environment: {
            ...row.environment,
            HOME: row.cache.home,
            TMPDIR: join(row.attemptRoot, 'private-not-created')
          },
          operations: row.cache.operations
        });
        expect(profile.env.HOME).toBe(row.cache.home);
        expect(profile.env.TMPDIR).toBe(join(row.attemptRoot, 'private-not-created'));
      }
      expect(readdirSync(row.cache.browsersPath)).toEqual(before);
      expect(readFileSync(row.cache.firefoxExecutable)).toEqual(executableBefore);
    }
  );

  it('does not let shared cache selection redirect release output or npm configuration', () => {
    const row = fixture();
    const args = [
      '--manifest',
      join(row.attemptRoot, 'manifest.json'),
      '--transport-mode',
      'local-private-v1',
      '--result-json',
      join(row.cache.browsersPath, 'result.json')
    ];
    expect(() =>
      resolveCommandProfile('firefox-smoke-v1', args, {
        environment: row.environment,
        operations: row.cache.operations
      })
    ).toThrow();
    expect(() =>
      resolveCommandProfile('firefox-verify-v1', args.slice(0, 4), {
        environment: {
          ...row.environment,
          NPM_CONFIG_USERCONFIG: join(row.cache.browsersPath, 'npm-userconfig')
        },
        operations: row.cache.operations
      })
    ).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
  });
});

describe('Firefox opt-in save scenario grammar', () => {
  const base = [
    'node',
    'scripts/run-bounded-command.mjs',
    '--profile',
    'firefox-smoke-v1',
    '--',
    '--manifest',
    '/tmp/attempt/manifest.json',
    '--transport-mode',
    'local-private-v1',
    '--result-json',
    '/tmp/attempt/result.json'
  ];

  it('accepts the default smoke and the sole explicit save scenario', () => {
    expect(parseManagedCommandInvocationArgv(base)).toMatchObject({
      profileId: 'firefox-smoke-v1'
    });
    expect(
      parseManagedCommandInvocationArgv([...base, '--scenario', 'save-retry-v1'])?.arguments
    ).toEqual([...base.slice(5), '--scenario', 'save-retry-v1']);
  });

  it.each([
    ['--scenario', 'arbitrary'],
    ['--scenario', 'save-retry-v1', '--scenario', 'save-retry-v1'],
    ['--scenario']
  ])('rejects unsupported, duplicate or incomplete scenarios: %j', (...extra) => {
    expect(() => parseManagedCommandInvocationArgv([...base, ...extra])).toThrow();
  });
});
