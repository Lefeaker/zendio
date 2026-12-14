import { defineConfig } from '@playwright/test';

// Consume the installed production bundle without invoking the development web server.
export default defineConfig({
  testDir: '..',
  testMatch: [
    '**/sessionLifecycleRecovery.browser.test.ts',
    '**/attachmentOutputIntegrity.browser.test.ts'
  ],
  grep: /installed notebook|worker interruption after durable attachment|continuation rechecks|installed download output/,
  outputDir: '../../../test-results/installed-recovery',
  timeout: 60000,
  retries: 0,
  workers: 1,
  reporter: 'list'
});
