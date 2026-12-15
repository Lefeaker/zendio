import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());

it('uses the CI suite configurations as distinct projects for the default test command', async () => {
  const root = await import('../../../vitest.config');
  const projects = root.default.test?.projects;
  expect(projects).toEqual(['./vitest.unit.config.ts', './vitest.e2e.config.ts']);
  const unit = await import('../../../vitest.unit.config');
  const integration = await import('../../../vitest.e2e.config');
  expect(unit.default.test?.name).toBe('unit');
  expect(unit.default.test?.setupFiles).toContain('tests/setup/globalSetup.ts');
  expect(integration.default.test?.name).toBe('e2e');
  expect(integration.default.test?.setupFiles).toContain('tests/e2e/setup.ts');
});

it('runs tooling in Node without the extension or page fixtures', () => {
  expect(globalThis.chrome).toBeUndefined();
  expect(globalThis.HTMLElement).toBeUndefined();
  expect(globalThis).not.toHaveProperty('__AIIINOB_TEST_STITCH_ASSETS__');
});

it('rejects focused browser tests in CI, including the bundled and standalone runners', async () => {
  vi.stubEnv('CI', 'true');
  const configs = await Promise.all([
    import('../../../playwright.config'),
    import('../../../playwright.visual-ci.config'),
    import('../../../playwright.reader.config'),
    import('../../../playwright.bundled-chromium.config'),
    import('../../../playwright.chromium-desktop.config'),
    import('../../e2e/performance/playwright.config')
  ]);
  for (const config of configs) expect(config.default.forbidOnly).toBe(true);
});

it('uses two workers only for the State and Architecture browser scripts', async () => {
  vi.stubEnv('CI', 'true');
  vi.stubEnv('PLAYWRIGHT_WEB_SERVER_PORT', '4201');
  for (const [script, workers] of [
    ['test:e2e:browser:state', 2],
    ['test:e2e:browser:architecture', 2],
    ['test:e2e:browser:video', 1],
    ['test:e2e:browser:reader-panel', 1],
    ['test:e2e:browser:state:partial', 1],
    [undefined, 1]
  ] satisfies [string | undefined, number][]) {
    vi.stubEnv('npm_lifecycle_event', script);
    vi.resetModules();
    const { default: config } = await import('../../../playwright.reader.config');
    expect(config, script).toMatchObject({
      workers,
      fullyParallel: false,
      retries: 1,
      timeout: 60000,
      webServer: {
        command: 'PLAYWRIGHT_WEB_SERVER_PORT=4201 node scripts/start-playwright-web-server.mjs',
        reuseExistingServer: false
      }
    });
  }
});

it('partitions only CI visual runs and leaves the complete local and Firefox routes intact', async () => {
  vi.stubEnv('CI', 'true');
  vi.stubEnv('PLAYWRIGHT_INCLUDE_FIREFOX', '1');
  vi.resetModules();
  const { default: full } = await import('../../../playwright.config');
  const { default: matrix } = await import('../../../playwright.visual-ci.config');
  const yaml = '**/tests/visual/yaml-config.interaction.spec.ts';
  const smoke = '**/tests/visual/migration-harness.spec.ts';
  const installed = [
    '**/ai.configuration.spec.ts',
    '**/desktop-vault.spec.ts',
    '**/learning.onboarding.spec.ts'
  ];
  expect(full.testIgnore).toBeUndefined();
  expect(full.projects?.map(({ name, testIgnore }) => [name, testIgnore])).toEqual([
    ['chromium-desktop', undefined],
    ['chromium-tablet', installed],
    ['chromium-mobile', installed],
    ['firefox-desktop', undefined]
  ]);
  const [desktop, tablet, mobile, firefox] = full.projects ?? [];
  expect(matrix).toEqual({
    ...full,
    projects: [
      { ...desktop, testIgnore: [yaml, smoke] },
      { ...tablet, testIgnore: [...installed, yaml] },
      { ...mobile, testIgnore: [...installed, yaml] },
      firefox
    ]
  });
});

it('preserves native reporters and records observations locally and in CI', async () => {
  vi.stubEnv('CI', 'true');
  vi.stubEnv('GITHUB_ACTIONS', 'true');
  vi.resetModules();
  const unit = await import('../../../vitest.unit.config');
  const integration = await import('../../../vitest.e2e.config');
  for (const config of [unit.default, integration.default]) {
    expect(config.test?.reporters).toEqual([
      'default',
      'github-actions',
      ['./tests/utils/vitestMetrics.ts', { suite: config.test?.name }]
    ]);
  }
  const { default: visual } = await import('../../../playwright.visual-ci.config');
  const { default: reader } = await import('../../../playwright.reader.config');
  expect(visual.reporter).toEqual([
    ['list'],
    ['github'],
    ['html', expect.objectContaining({ open: 'never' })],
    ['./tests/utils/playwrightMetrics.ts', { suite: 'visual' }]
  ]);
  expect(reader.reporter).toEqual([
    ['list'],
    ['github'],
    ['./tests/utils/playwrightMetrics.ts', { suite: 'interaction' }]
  ]);
  vi.stubEnv('CI', undefined);
  vi.resetModules();
  const configs = [
    (await import('../../../vitest.config')).default,
    (await import('../../../vitest.unit.config')).default,
    (await import('../../../vitest.e2e.config')).default
  ];
  for (const config of configs) {
    expect(config.test?.reporters).toEqual([
      'default',
      ['./tests/utils/vitestMetrics.ts', { suite: config.test?.name ?? 'combined' }]
    ]);
  }
  expect((await import('../../../playwright.config')).default.reporter).toEqual([
    ['list'],
    ['./tests/utils/playwrightMetrics.ts', { suite: 'visual' }]
  ]);
  expect((await import('../../../playwright.reader.config')).default.reporter).toEqual([
    ['list'],
    ['./tests/utils/playwrightMetrics.ts', { suite: 'interaction' }]
  ]);
});
