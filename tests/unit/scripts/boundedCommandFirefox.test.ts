import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { uptime } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSharedFirefoxFixture } from '../../utils/firefoxBrowserInputFixture';
import {
  COMMAND_LIMITS,
  type CommandBoundaryProfileId,
  resolveCommandProfile,
  resolveFirefoxBrowserInput
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import { runBoundedCommand, startBoundedCommand } from '../../../scripts/utils/boundedCommand.mjs';
import {
  cleanEnvironment,
  temporaryRoot,
  sha256,
  installAttemptConfigs,
  spawnAfter
} from './commandBoundaryFixtures';
import { ciInstallFixture, releaseAttemptFixture } from './commandAttemptFixtures';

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

describe('bounded command ownership', () => {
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
