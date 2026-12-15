import { realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildClosedCommandEnvironment,
  parseManagedCommandInvocationArgv,
  resolveCommandProfile
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import { startBoundedCommand } from '../../../scripts/utils/boundedCommand.mjs';
import { cleanEnvironment, temporaryRoot, installAttemptConfigs } from './commandBoundaryFixtures';
import { verifiedNpmLifecycleEnvironment } from './npmLifecycleFixture';

describe('bounded command ownership', () => {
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
    ])('rejects a %s override', async (key, value) => {
      const { buildQualityCommandEnvironment } =
        await import('../../../scripts/utils/buildQualityCommandEnvironment.mjs');
      const input = { ...environment(), [key]: value };
      expect(() => buildQualityCommandEnvironment(input)).toThrow();
    });
  });

  it('rejects a changed Node executable identity after successful npm discovery', () => {
    const environment = cleanEnvironment();
    const resolveProfile = () =>
      resolveCommandProfile('npm-script-standard-v1', ['lint'], { environment });
    const descriptor = Object.getOwnPropertyDescriptor(process, 'execPath');
    if (!descriptor) throw new Error('Missing executable descriptor');
    expect(resolveProfile().executable).toBe(realpathSync(process.execPath));
    const replacement = join(temporaryRoot(), 'node');
    writeFileSync(replacement, 'not executable', { mode: 0o600 });
    try {
      Object.defineProperty(process, 'execPath', { ...descriptor, value: replacement });
      expect(resolveProfile).toThrow('RUNTIME_NODE_IDENTITY');
    } finally {
      Object.defineProperty(process, 'execPath', descriptor);
    }
  });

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

  it('revalidates GitHub Actions lifecycle authority after a successful resolution', () => {
    const environment = verifiedNpmLifecycleEnvironment({ githubActions: true });
    const resolveProfile = () =>
      resolveCommandProfile('npm-script-standard-v1', ['lint'], { environment });
    expect(resolveProfile().env).toMatchObject({ CI: 'true', GITHUB_ACTIONS: 'true' });
    environment.CIRCLECI = 'true';
    expect(resolveProfile).toThrow('NPM_CONFIG_AUTHORITY_INVALID');
  });

  it('retains the local user-agent projection with exact CI=1 notifier suppression', () => {
    const environment = verifiedNpmLifecycleEnvironment({ extra: { CI: '1' } });
    const spec = resolveCommandProfile('css-selector-v1', ['src/options/**/*.css'], {
      environment
    });

    expect(environment.npm_config_user_agent).not.toContain(' ci/');
    expect(spec.env).toMatchObject({ CI: '1' });
    expect(spec.commandContext).toMatchObject({ attemptConfigAuthority: true });
  });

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
});
