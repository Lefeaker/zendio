import { defineConfig } from 'vitest/config';
import { testReporters, createVitestAliases } from './vitest.shared';

export default defineConfig({
  resolve: {
    alias: createVitestAliases({ includeLegacySrcPattern: true })
  },
  test: {
    name: 'unit',
    ...testReporters('unit'),
    globals: true,
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/setup/i18nAssetFetch.ts', 'tests/setup/globalSetup.ts'],
    pool: 'threads',
    // Coverage runs the entire suite in one process. Keep each parallel shard serial.
    maxWorkers: process.argv.includes('--coverage') ? 2 : 1,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.d.ts',
        'src/dev/**',
        'src/**/__tests__/**',
        'src/**/types.ts',
        'src/options/widgets/shared/**',
        'src/styles/**'
      ],
      thresholds: {
        statements: 76.5,
        lines: 77,
        functions: 77.5,
        branches: 66.5
      }
    }
  }
});
