import path from 'node:path';
import { recoverySelection } from './tests/e2e/performance/recoveryShards';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const configuredPort = Number(process.env.PLAYWRIGHT_WEB_SERVER_PORT ?? '4182');
const playwrightReaderPort =
  Number.isFinite(configuredPort) && configuredPort > 0 ? configuredPort : 4182;
const playwrightReaderBaseUrl = `http://127.0.0.1:${playwrightReaderPort}`;
const playwrightOutputDir = process.env.PLAYWRIGHT_OUTPUT_DIR
  ? path.resolve(__dirname, process.env.PLAYWRIGHT_OUTPUT_DIR)
  : path.join(__dirname, 'test-results');

// Only the two named browser groups share a build and a single reporter across workers.
const script = process.env.npm_lifecycle_event;
const parallelGroup =
  script === 'test:e2e:browser:state' || script === 'test:e2e:browser:architecture';

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  testDir: path.join(__dirname, 'tests/e2e'),
  outputDir: playwrightOutputDir,
  timeout: 60000,
  retries: process.env.CI ? 1 : 0,
  workers: parallelGroup ? 2 : 1,
  fullyParallel: false,
  ...(script === 'test:e2e:browser:state' ? recoverySelection(false) : {}),
  reporter: process.env.CI
    ? [['list'], ['github'], ['./tests/utils/playwrightMetrics.ts', { suite: 'interaction' }]]
    : [['list'], ['./tests/utils/playwrightMetrics.ts', { suite: 'interaction' }]],
  webServer: {
    command: `PLAYWRIGHT_WEB_SERVER_PORT=${playwrightReaderPort} node scripts/start-playwright-web-server.mjs`,
    url: `${playwrightReaderBaseUrl}/options/index.html`,
    reuseExistingServer: false,
    timeout: 180000
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } }
    }
  ]
});
