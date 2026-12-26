import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMAND_LIMITS,
  R03_CI_JOB_SEQUENCE_RESERVATIONS,
  type CommandBoundaryProfileId,
  parseManagedCommandInvocationArgv,
  resolveCommandProfile
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import {
  cleanEnvironment,
  temporaryRoot,
  sha256,
  installAttemptConfigs
} from './commandBoundaryFixtures';
import { readCiFixtureDirectory, ciInstallFixture } from './commandAttemptFixtures';

const TEST_RELEASE_BROWSERS: ('chrome' | 'firefox')[] = ['chrome', 'firefox'];
function gitValue(args: string[]): string {
  const result = spawnSync('/usr/bin/git', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' }
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function localBrowserInstallFixture() {
  const root = realpathSync(temporaryRoot());
  installAttemptConfigs(root);
  const cache = join(root, 'playwright-browsers');
  mkdirSync(cache, { mode: 0o700 });
  return {
    root,
    cache,
    environment: cleanEnvironment({
      ZENDIO_LOCAL_ATTEMPT_ROOT: root,
      ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: root,
      PLAYWRIGHT_BROWSERS_PATH: cache,
      NPM_CONFIG_USERCONFIG: join(root, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(root, 'install/npm-globalconfig')
    })
  };
}

function selectedBrowserInstall(environment: NodeJS.ProcessEnv) {
  return resolveCommandProfile(
    'playwright-install-v1',
    ['chromium-with-deps', '--proxy=loopback-7890'],
    { environment }
  );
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
});

describe('bounded command ownership', () => {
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
    ['wrong port', '--proxy=loopback-7891'],
    ['HTTP URL', '--proxy=http://127.0.0.1:7890'],
    ['embedded credentials', '--proxy=http://user:password@127.0.0.1:7890'],
    ['HTTPS URL', '--proxy=https://127.0.0.1:7890'],
    ['SOCKS URL', '--proxy=socks5://127.0.0.1:7890'],
    ['hostname', '--proxy=localhost:7890'],
    ['split flag', '--proxy', 'loopback-7890'],
    ['duplicate flag', '--proxy=loopback-7890', '--proxy=loopback-7890'],
    ['registry override', '--proxy=loopback-7890', '--registry=https://example.invalid'],
    ['TLS override', '--proxy=loopback-7890', '--strict-ssl=false']
  ])('rejects unsupported local proxy arguments before setup: %s', (_label, ...args) => {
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

  it('admits the npm proxy selector only in local dependency installation', () => {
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

  it.each(['chromium', 'firefox'])(
    'scopes the local HTTPS proxy to the %s install command',
    (browser) => {
      const { root, cache, environment } = localBrowserInstallFixture();
      const direct = resolveCommandProfile('playwright-install-v1', [`${browser}-with-deps`], {
        environment: cleanEnvironment()
      });
      expect(Object.keys(direct.env).some((key) => /proxy/iu.test(key))).toBe(false);
      expect(direct.commandContext).toBeUndefined();
      const invocation = parseManagedCommandInvocationArgv([
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'playwright-install-v1',
        '--',
        `${browser}-with-deps`,
        '--proxy=loopback-7890'
      ]);
      if (invocation.kind !== 'profile') throw new Error('Expected an install profile');
      // A second browser can be installed into the same attempt.
      if (browser === 'firefox') mkdirSync(join(cache, 'chromium-existing'));
      const selected = resolveCommandProfile(invocation.profileId, invocation.arguments, {
        environment: {
          ...environment,
          PLAYWRIGHT_DOWNLOAD_HOST: 'https://example.invalid',
          PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST: 'https://example.invalid',
          PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: '9999999',
          NODE_TLS_REJECT_UNAUTHORIZED: '0'
        }
      });
      expect(selected).toEqual({
        ...direct,
        env: {
          ...direct.env,
          NPM_CONFIG_USERCONFIG: environment.NPM_CONFIG_USERCONFIG,
          NPM_CONFIG_GLOBALCONFIG: environment.NPM_CONFIG_GLOBALCONFIG,
          PLAYWRIGHT_BROWSERS_PATH: cache,
          HTTPS_PROXY: 'http://127.0.0.1:7890'
        },
        commandContext: {
          attemptConfigAuthority: true,
          attemptRoot: root,
          userconfig: environment.NPM_CONFIG_USERCONFIG,
          globalconfig: environment.NPM_CONFIG_GLOBALCONFIG
        }
      });
      expect(selected.argv.slice(1)).toEqual(['install', '--with-deps', browser]);
      expect(selected.limits).toBe(COMMAND_LIMITS.browser);
      const directProfiles: [CommandBoundaryProfileId, string[]][] = [
        ['playwright-install-v1', [`${browser}-with-deps`]],
        ['playwright-v1', ['test']]
      ];
      for (const [profile, args] of directProfiles) {
        const next = resolveCommandProfile(profile, args, { environment });
        expect(Object.keys(next.env).some((key) => /proxy/iu.test(key))).toBe(false);
      }
    }
  );

  it.each([
    ['chromium-with-deps', '--proxy=http://127.0.0.1:7890'],
    ['firefox-with-deps', '--proxy=loopback-7891'],
    ['chromium-with-deps', '--proxy', 'loopback-7890'],
    ['--proxy=loopback-7890', 'chromium-with-deps'],
    ['chromium-with-deps', '--proxy=loopback-7890', '--force'],
    ['webkit-with-deps', '--proxy=loopback-7890']
  ])('rejects invalid Playwright install arguments %j (case %#)', (...args) => {
    expect(() =>
      parseManagedCommandInvocationArgv([
        'node',
        'scripts/run-bounded-command.mjs',
        '--profile',
        'playwright-install-v1',
        '--',
        ...args
      ])
    ).toThrow('PLAYWRIGHT_INSTALL_ARGUMENTS_INVALID');
  });

  const phaseProfiles: CommandBoundaryProfileId[] = [
    'playwright-browser-install-v1',
    'playwright-host-deps-platform-v1'
  ];
  it.each(phaseProfiles)('keeps the local proxy selector out of %s', (profile) => {
    expect(() =>
      resolveCommandProfile(profile, ['chromium-with-host-deps', '--proxy=loopback-7890'])
    ).toThrow('PLAYWRIGHT_PHASE_ARGUMENTS_INVALID');
  });

  it.each([
    ['HTTPS_PROXY', 'ENVIRONMENT_FORBIDDEN'],
    ['no_proxy', 'ENVIRONMENT_FORBIDDEN'],
    ['NODE_EXTRA_CA_CERTS', 'ENVIRONMENT_FORBIDDEN'],
    ['CI', 'LOCAL_ENVIRONMENT_INVALID'],
    ['github_actions', 'LOCAL_ENVIRONMENT_INVALID'],
    ['RUNNER_TEMP', 'LOCAL_ENVIRONMENT_INVALID'],
    ['ZENDIO_JOB_CLASS', 'LOCAL_ENVIRONMENT_INVALID'],
    ['ZENDIO_EXPECTED_RELEASE_SHA', 'LOCAL_ENVIRONMENT_INVALID'],
    ['WEB_EXT_API_SECRET', 'STORE_CREDENTIAL_FORBIDDEN']
  ])('rejects %s during local browser proxy selection', (key, error) => {
    const { environment } = localBrowserInstallFixture();
    expect(() => selectedBrowserInstall({ ...environment, [key]: 'unexpected' })).toThrow(error);
  });

  it.each([
    ['ZENDIO_LOCAL_ATTEMPT_ROOT', 'LOCAL_ATTEMPT_ROOT_INVALID', 'NPM_CONFIG_AUTHORITY_INVALID'],
    ['ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT', 'PLAYWRIGHT_BROWSERS_PATH_INVALID'],
    ['PLAYWRIGHT_BROWSERS_PATH', 'PLAYWRIGHT_BROWSERS_PATH_INVALID'],
    ['NPM_CONFIG_USERCONFIG', 'NPM_CONFIG_AUTHORITY_INVALID'],
    ['NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_AUTHORITY_INVALID']
  ])(
    'requires the private installation path for %s',
    (key, missingCode, foreignCode = missingCode) => {
      const { environment } = localBrowserInstallFixture();
      const other = localBrowserInstallFixture();
      expect(() => selectedBrowserInstall({ ...environment, [key]: undefined })).toThrow(
        expect.objectContaining({ code: missingCode })
      );
      expect(() =>
        selectedBrowserInstall({ ...environment, [key]: other.environment[key] })
      ).toThrow(expect.objectContaining({ code: foreignCode }));
    }
  );

  it('rejects shared or redirected browser caches and modified npm settings', () => {
    const { cache, root, environment } = localBrowserInstallFixture();
    const config = join(root, 'install/npm-userconfig');
    writeFileSync(config, 'strict-ssl=false\n');
    expect(() => selectedBrowserInstall(environment)).toThrow('NPM_CONFIG_IDENTITY_INVALID');
    writeFileSync(config, '');
    chmodSync(cache, 0o755);
    expect(() => selectedBrowserInstall(environment)).toThrow('RELEASE_DIRECTORY_INVALID');
    renameSync(cache, join(root, 'moved'));
    symlinkSync(temporaryRoot(), cache);
    expect(() => selectedBrowserInstall(environment)).toThrow('RELEASE_DIRECTORY_INVALID');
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
});
