import { defineConfig } from 'vitest/config';

// The default command must use the same fixtures, aliases and exclusions as CI.
export default defineConfig({
  test: {
    maxWorkers: 1,
    projects: ['./vitest.unit.config.ts', './vitest.e2e.config.ts']
  }
});
