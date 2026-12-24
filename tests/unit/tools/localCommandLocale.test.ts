import {
  BROWSER_NPM_SCRIPTS,
  type CommandBoundaryProfileId,
  resolveCommandProfile
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import { vi } from 'vitest';

// Locale and argv depend on the selected profile and platform. The G00 routes
// in localCommandParallelization.test.ts also resolve the installed npm CLI.
vi.mock('../../../tools/npm-audit-regression/runtime-discovery.mjs', () => ({
  detectNpmCommand: () => ({ nodePath: '/fixture/bin/node', cliPath: '/fixture/npm-cli.js' })
}));

type LocaleCommandCase = { name: string; profile: CommandBoundaryProfileId; args: string[] };

describe('local command parallelization contract', () => {
  for (const platform of ['linux', 'darwin']) {
    it.each<LocaleCommandCase>([
      { name: 'Playwright', profile: 'playwright-v1', args: ['test'] },
      {
        name: 'installed recovery',
        profile: 'playwright-v1',
        args: ['test', '--config=tests/e2e/performance/installedRecovery.config.ts']
      },
      ...BROWSER_NPM_SCRIPTS.map<LocaleCommandCase>((script) => ({
        name: script,
        profile: 'npm-script-browser-v1',
        args: [script]
      })),
      { name: 'Vitest', profile: 'vitest-v1', args: ['run'] }
    ])(`owns the locale of $name on ${platform}`, ({ profile, args }) => {
      const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
      if (!descriptor) throw new Error('Missing platform descriptor');
      const environment = {
        HOME: process.env.HOME ?? '/tmp',
        LANG: 'caller-locale',
        LC_ALL: 'caller-locale'
      };
      Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
      try {
        const locale = profile !== 'vitest-v1' && platform === 'linux' ? 'C.UTF-8' : 'C';
        const command = resolveCommandProfile(profile, args, { environment });
        expect(command.env).toMatchObject({ LANG: locale, LC_ALL: locale, TZ: 'UTC' });
        for (const shard of ['reader', 'video', 'other']) {
          const partition = resolveCommandProfile(profile, args, {
            environment: { ...environment, ZENDIO_RECOVERY_SHARD: shard }
          });
          const selected =
            args[0] === 'test:e2e:browser:state' ||
            args.includes('--config=tests/e2e/performance/installedRecovery.config.ts');
          expect(partition.env).toEqual(
            selected ? { ...command.env, ZENDIO_RECOVERY_SHARD: shard } : command.env
          );
        }
        if (profile === 'npm-script-browser-v1')
          expect(command.argv.slice(-2)).toEqual(['run', args[0]]);
        expect(environment.LANG).toBe('caller-locale');
        expect(environment.LC_ALL).toBe('caller-locale');
      } finally {
        Object.defineProperty(process, 'platform', descriptor);
      }
    });
  }
});
