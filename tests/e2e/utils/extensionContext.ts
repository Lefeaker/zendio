import { chromium } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXTENSION_PATH = path.resolve(
  fileURLToPath(new URL('../../../', import.meta.url)),
  process.env.PLAYWRIGHT_DIST_DIR ?? 'build/dist'
);

// Standalone production suites have no build server and must measure the fixed build:fast output.
export function requireInstalledDist(): string {
  if (EXTENSION_PATH !== path.resolve('build/dist')) {
    throw new Error('Installed extension suites must launch the verified build/dist directory.');
  }
  return EXTENSION_PATH;
}

// Native chrome.downloads needs Preferences before Chromium starts. Only the profile is
// temporary. Downloads stay in the test output for assertions and failure evidence.
export async function launchExtensionContext(
  downloads: string,
  options: { acceptDownloads?: false; viewport?: { width: number; height: number } } = {}
) {
  const profile = await mkdtemp(path.join(tmpdir(), 'zendio-extension-'));
  const removeProfile = () => rm(profile, { recursive: true, force: true });
  try {
    await mkdir(path.join(profile, 'Default'));
    await mkdir(downloads, { recursive: true });
    await writeFile(
      path.join(profile, 'Default', 'Preferences'),
      JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } })
    );
    const started = performance.now();
    const context = await chromium.launchPersistentContext(profile, {
      headless: true,
      channel: 'chromium',
      ...options,
      args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`]
    });
    return {
      context,
      started,
      async close() {
        try {
          await context.close();
        } finally {
          await removeProfile();
        }
      }
    };
  } catch (error) {
    await removeProfile();
    throw error;
  }
}
