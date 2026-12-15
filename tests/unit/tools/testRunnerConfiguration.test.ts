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
    import('../../../playwright.reader.config'),
    import('../../../playwright.bundled-chromium.config'),
    import('../../../playwright.chromium-desktop.config'),
    import('../../e2e/performance/playwright.config')
  ]);
  for (const config of configs) expect(config.default.forbidOnly).toBe(true);
});
