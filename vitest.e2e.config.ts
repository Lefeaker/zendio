import { defineConfig } from 'vitest/config';
import { testReporters, createVitestAliases } from './vitest.shared';

export default defineConfig({
  resolve: {
    alias: createVitestAliases()
  },
  test: {
    name: 'e2e',
    ...testReporters('e2e'),
    globals: true,
    environment: 'node',
    include: ['tests/e2e/**/*.test.ts'],
    exclude: [
      'tests/e2e/readerPanelFlow.test.ts',
      'tests/e2e/videoPanelFlow.test.ts',
      'tests/e2e/**/*.browser.test.ts'
    ],
    setupFiles: ['tests/setup/i18nAssetFetch.ts', 'tests/e2e/setup.ts'],
    // Disable file parallelism to prevent state pollution in harness
    fileParallelism: false
  }
});
