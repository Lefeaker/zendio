import { defineConfig } from 'vitest/config';
import { testReporters } from './vitest.shared';

// The default command must use the same fixtures, aliases and exclusions as CI.
export default defineConfig({
  test: {
    ...testReporters('combined'),
    maxWorkers: 1,
    projects: ['./vitest.unit.config.ts', './vitest.e2e.config.ts']
  }
});
