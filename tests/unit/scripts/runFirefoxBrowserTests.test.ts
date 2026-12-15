import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runFirefoxBrowserTests } from '../../../scripts/run-firefox-browser-tests.mjs';

describe('Firefox browser compatibility runner', () => {
  it('uses the lock-owned Playwright CLI without npx or implicit installation', () => {
    const spawnSyncImpl = vi.fn(
      (_command: string, _args: string[], _options: { env: Record<string, string> }) => ({
        status: 0,
        signal: null
      })
    );
    runFirefoxBrowserTests({
      existsImpl: () => true,
      spawnSyncImpl,
      firefoxExecutable: '/private/playwright/firefox',
      cliPath: '/private/repo/node_modules/playwright/cli.js'
    });

    expect(spawnSyncImpl).toHaveBeenCalledWith(
      process.execPath,
      [
        '/private/repo/node_modules/playwright/cli.js',
        'test',
        'tests/visual/yaml-config.interaction.spec.ts',
        '--project=firefox-desktop'
      ],
      expect.objectContaining({
        shell: false,
        env: expect.objectContaining({ PLAYWRIGHT_INCLUDE_FIREFOX: '1' })
      })
    );
    expect(spawnSyncImpl.mock.calls[0]?.[2]?.env).not.toHaveProperty('WEB_EXT_API_SECRET');
  });

  it('isolates application data per launch and cleans up even on failure', () => {
    const roots = new Set<string>();
    vi.stubEnv('MOZ_APP_DATA', '/external');
    vi.stubEnv('MOZ_LOCAL_APP_DATA', '/external');
    try {
      for (const status of [0, 1]) {
        const run = () =>
          runFirefoxBrowserTests({
            existsImpl: () => true,
            spawnSyncImpl: (
              _command: string,
              _args: string[],
              { env }: { env: Record<string, string> }
            ) => {
              const { MOZ_APP_DATA: data, MOZ_LOCAL_APP_DATA: cache } = env;
              expect(data).not.toBe('/external');
              expect(data).not.toBe(cache);
              expect(dirname(data)).toBe(dirname(cache));
              roots.add(dirname(data));
              for (const path of [data, cache]) {
                expect(statSync(path).isDirectory()).toBe(true);
                expect(statSync(path).mode & 0o777).toBe(0o700);
              }
              return { status, signal: null };
            }
          });
        if (status) expect(run).toThrow('FIREFOX_BROWSER_TEST_FAILED:1');
        else run();
        for (const root of roots) expect(existsSync(root)).toBe(false);
      }
      expect(roots.size).toBe(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('stops for host provisioning when the lock-matched Firefox binary is absent', () => {
    const spawnSyncImpl = vi.fn();
    expect(() =>
      runFirefoxBrowserTests({
        existsImpl: () => false,
        spawnSyncImpl,
        firefoxExecutable: '/private/playwright/firefox',
        cliPath: '/private/repo/node_modules/playwright/cli.js'
      })
    ).toThrow('FIREFOX_BROWSER_NOT_INSTALLED');
    expect(spawnSyncImpl).not.toHaveBeenCalled();
  });
});
