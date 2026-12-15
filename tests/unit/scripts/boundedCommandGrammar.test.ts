import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMAND_LIMITS,
  DIRECT_ROOT_COORDINATOR_GRAMMARS,
  PROFILE_IDS,
  R03_CI_JOB_SEQUENCE_RESERVATIONS,
  TASK_GRAPH_POLICIES,
  type CommandBoundaryProfileId,
  buildClosedCommandEnvironment,
  parseManagedCommandInvocationArgv
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import { cleanEnvironment } from './commandBoundaryFixtures';

describe('bounded command ownership', () => {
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
    ['unsupported', '--scenario', 'arbitrary'],
    ['duplicate', '--scenario', 'save-retry-v1', '--scenario', 'save-retry-v1'],
    ['missing value', '--scenario']
  ])('rejects unsupported, duplicate or incomplete scenarios: %s', (_label, ...extra) => {
    expect(() => parseManagedCommandInvocationArgv([...base, ...extra])).toThrow();
  });
});
