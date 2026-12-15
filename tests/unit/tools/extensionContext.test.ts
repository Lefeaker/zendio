import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { launchExtensionContext } from '../../e2e/utils/extensionContext';

it('removes the prepared profile when Chromium fails to launch and retains the download output', async () => {
  const output = await mkdtemp(join(tmpdir(), 'zendio-download-output-'));
  const downloads = join(output, 'downloads');
  const failure = new Error('Chromium failed to start');
  let preferences = '';
  // Only replace the browser process. Inspect native Preferences on disk before startup fails.
  const launch = vi
    .spyOn(chromium, 'launchPersistentContext')
    .mockImplementation(async (profile) => {
      preferences = await readFile(join(String(profile), 'Default', 'Preferences'), 'utf8');
      throw failure;
    });
  try {
    await expect(launchExtensionContext(downloads)).rejects.toBe(failure);
    expect(JSON.parse(preferences)).toEqual({
      download: { default_directory: downloads, prompt_for_download: false }
    });
    expect(existsSync(String(launch.mock.calls[0][0]))).toBe(false);
    expect(existsSync(downloads)).toBe(true);
  } finally {
    launch.mockRestore();
    await rm(output, { recursive: true, force: true });
  }
});
