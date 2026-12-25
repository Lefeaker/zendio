import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import { recoverySelection } from './recoveryShards';
import { requireInstalledDist } from '../utils/extensionContext';

// This suite must exercise the Chrome bundle used by the installed extension fixtures.
const dist = requireInstalledDist();
const manifest: chrome.runtime.ManifestV3 = JSON.parse(readFileSync(resolve(dist, 'manifest.json'), 'utf8'));
if (
  !manifest.background?.service_worker ||
  existsSync(resolve(dist, 'content-orchestrator-harness.html'))
) {
  throw new Error('Installed recovery requires a Chrome production build (build:fast).');
}

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  testDir: '..',
  testMatch: [
    '**/sessionLifecycleRecovery.browser.test.ts',
    '**/optionsCrossContextMutation.browser.test.ts',
    '**/sessionNotebookRecovery.browser.test.ts',
    '**/attachmentOutputIntegrity.browser.test.ts'
  ],
  ...recoverySelection(true),
  outputDir: '../../../test-results/installed-recovery',
  timeout: 60000,
  retries: 0,
  workers: 1,
  // Keep metrics last so a rejected recovery matrix is reported as failed.
  reporter: [
    ['list'],
    ['./installedRecoveryReporter.ts'],
    ['../../utils/playwrightMetrics.ts', { suite: 'installed-recovery' }]
  ]
});
