import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  type CommandBoundaryProfileId,
  buildClosedCommandEnvironment,
  resolveCommandProfile
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import packageJson from '../../../package.json';
import { cleanEnvironment } from './commandBoundaryFixtures';
import { verifiedNpmLifecycleEnvironment } from './npmLifecycleFixture';

// Supply the npm identity only for mapping cases. The resolver still reads the installed
// provider metadata and validates each fresh pair of attempt configs. Real discovery
// and changed-input admission live in boundedCommandNpmRuntime.test.ts.
vi.mock('../../../tools/npm-audit-regression/runtime-discovery.mjs', () => ({
  detectNpmCommand() {
    const nodePath = realpathSync(process.execPath);
    const cliPath = realpathSync(join(dirname(nodePath), 'npm'));
    return {
      nodePath,
      cliPath,
      packagePath: resolve(dirname(cliPath), '..', 'package.json'),
      runtimePrefix: resolve(dirname(nodePath), '..'),
      version: '11.19.0',
      policy: { nodeVersion: process.version }
    };
  }
}));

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

describe('bounded command ownership', () => {
  it('isolates optional incremental application checks from required checks and caller paths', () => {
    const environment = cleanEnvironment();
    const alias = 'typecheck:app:local';
    const required = 'tsc --noEmit --project tsconfig.json';
    expect(packageJson.scripts['typecheck:app']).toBe(required);
    expect(packageJson.scripts[alias]).toBe(
      required + ' --incremental --tsBuildInfoFile tmp/quality/typecheck-app.tsbuildinfo'
    );
    expect(
      resolveCommandProfile('npm-script-standard-v1', [alias], { environment }).argv
    ).toContain(alias);
    expect(() =>
      resolveCommandProfile(
        'npm-script-standard-v1',
        [alias, '--', '--tsBuildInfoFile', '/tmp/override'],
        { environment }
      )
    ).toThrow('NPM_SCRIPT_ARGUMENTS_INVALID');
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

  for (const githubActions of [false, true]) {
    const provider = githubActions ? 'GitHub Actions ' : '';
    it.each(ATTEMPT_CONFIG_PROPAGATION_CASES)(
      `normalizes the complete verified ${provider}npm lifecycle config for %s`,
      (profileId, args) => {
        const environment = verifiedNpmLifecycleEnvironment({ githubActions });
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
          ...(githubActions ? { CI: 'true', GITHUB_ACTIONS: 'true' } : {}),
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

    it.each(NPM_LIFECYCLE_ALIASES)(
      `admits the verified ${provider}npm lifecycle projection for active alias %s`,
      (event) => {
        const environment = verifiedNpmLifecycleEnvironment({
          event,
          githubActions,
          includeLowercaseUserconfig: false
        });
        const spec = resolveCommandProfile(
          'node-script-standard-v1',
          ['scripts/verify-runtime.mjs'],
          {
            environment
          }
        );

        if (githubActions) expect(spec.env).toMatchObject({ CI: 'true', GITHUB_ACTIONS: 'true' });
        expect(spec.commandContext).toMatchObject({ attemptConfigAuthority: true });
        expect(
          Object.keys(spec.env)
            .filter((key) => key.toLowerCase().startsWith('npm_config_'))
            .sort()
        ).toEqual(['NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_USERCONFIG']);
      }
    );
  }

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

  it.each([
    ['HTTP_PROXY', ''],
    ['HTTP_PROXY', 'http://127.0.0.1:8080'],
    ['HTTPS_PROXY', ''],
    ['HTTPS_PROXY', 'http://127.0.0.1:8080'],
    ['npm_config_http_proxy', ''],
    ['npm_config_https_proxy', ''],
    ['npm_config_proxy', ''],
    ['CUSTOM_PROXY_ROUTE', '']
  ])('rejects direct or npm-lifecycle proxy authority %s (case %#)', (key, value) => {
    expect(() =>
      buildClosedCommandEnvironment(verifiedNpmLifecycleEnvironment({ extra: { [key]: value } }))
    ).toThrow('ENVIRONMENT_FORBIDDEN');
  });
});
