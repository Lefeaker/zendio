/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getServiceMock = vi.hoisted(() => vi.fn());
vi.mock('@shared/di', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/di')>()),
  getService: getServiceMock
}));
vi.mock('../../../src/background/services/analyticsEvents', () => ({
  trackUsageEvent: () => undefined
}));

import { writeMarkdownToVault } from '../../../src/background/services/obsidianWriter';
import { createLocalVaultPermissionPrompt } from '../../../src/content/runtime/localVaultPermissionPrompt';
import { SHOW_LOCAL_VAULT_PERMISSION_PROMPT } from '../../../src/shared/types/localVaultPermission';

const rest = {
  baseUrl: 'https://permission-fixture.example',
  apiKey: 'synthetic-loopback-key',
  vault: 'Example vault',
  localFolderId: 'fixture-local-folder'
};
const message = {
  type: SHOW_LOCAL_VAULT_PERMISSION_PROMPT,
  folderId: rest.localFolderId,
  folderName: 'Example folder'
} as const;
const setupPrompt = () =>
  createLocalVaultPermissionPrompt({
    window,
    document,
    runtime: { getURL: (path: string) => 'chrome-extension://fixture/' + path },
    resolveLocalization: () => Promise.resolve({ title: 'Permit local access', language: 'en' })
  });
const escape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

describe('local vault save permission lifecycle', () => {
  const restWrite = vi.fn(() => Promise.resolve());
  const localWrite = vi.fn(() => Promise.resolve());
  beforeEach(() => {
    vi.clearAllMocks();
    getServiceMock.mockReturnValue({
      restClient: { writeFile: restWrite },
      fileSystemAccess: {
        queryPermission: () => Promise.resolve('prompt'),
        writeFile: localWrite
      }
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    document
      .querySelectorAll('.aiob-local-vault-permission-overlay')
      .forEach((node) => node.remove());
  });

  it('cancels the write when the user dismisses the authorization dialog', async () => {
    const prompt = setupPrompt();
    const operation = writeMarkdownToVault(rest, 'article.md', 'audit note', {
      requestLocalVaultPermission: () => prompt.request(message)
    });
    await vi.waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    escape();
    await expect(operation).rejects.toMatchObject({
      message: 'LOCAL_VAULT_PERMISSION_CANCELLED',
      failureCategory: 'permission'
    });
    expect(restWrite).not.toHaveBeenCalled();
    expect(localWrite).not.toHaveBeenCalled();
  });

  it('permits an explicit one-time REST choice for the configured vault', async () => {
    await writeMarkdownToVault(rest, 'article.md', 'audit note', {
      requestLocalVaultPermission: () => Promise.resolve({ action: 'use-rest' })
    });
    expect(restWrite).toHaveBeenCalledOnce();
    expect(localWrite).not.toHaveBeenCalled();
  });

  it('rejects a failed authorization or a local-only fallback before any write', async () => {
    await expect(
      writeMarkdownToVault(rest, 'article.md', 'audit note', {
        requestLocalVaultPermission: () =>
          Promise.resolve({ action: 'failed', permissionState: 'denied' })
      })
    ).rejects.toMatchObject({ failureCategory: 'permission' });
    await expect(
      writeMarkdownToVault({ ...rest, apiKey: '' }, 'article.md', 'audit note', {
        requestLocalVaultPermission: () => Promise.resolve({ action: 'use-rest' })
      })
    ).rejects.toMatchObject({ failureCategory: 'permission' });
    expect(restWrite).not.toHaveBeenCalled();
    expect(localWrite).not.toHaveBeenCalled();
  });

  it('uses the same pre-write deadline for the save and its dialog', async () => {
    vi.useFakeTimers();
    const prompt = setupPrompt();
    const outcome = vi.fn();
    const operation = writeMarkdownToVault(rest, 'article.md', 'audit note', {
      deadlineAt: Date.now() + 120_000,
      requestLocalVaultPermission: ({ deadlineAt }) =>
        prompt.request({ ...message, ...(deadlineAt === undefined ? {} : { deadlineAt }) })
    }).then(
      () => {
        outcome('saved');
      },
      (error: Error) => {
        outcome(error.message);
      }
    );
    await vi.advanceTimersByTimeAsync(151_000);
    expect(outcome).toHaveBeenCalledExactlyOnceWith('REQUEST_TIMEOUT');
    expect(document.querySelector('iframe')).toBeNull();
    expect(restWrite).not.toHaveBeenCalled();
    expect(localWrite).not.toHaveBeenCalled();
    await operation;
  });

  it('settles the superseded request without closing its replacement', async () => {
    const prompt = setupPrompt();
    const first = vi.fn();
    void prompt.request(message).then(first);
    await vi.waitFor(() => expect(document.querySelectorAll('iframe')).toHaveLength(1));
    const second = prompt.request({ ...message, folderName: 'Different destination' });
    await vi.waitFor(() =>
      expect(document.querySelector('iframe')?.src).toContain('Different+destination')
    );
    escape();
    await expect(second).resolves.toEqual({ action: 'cancelled' });
    expect(first).toHaveBeenCalledExactlyOnceWith({ action: 'cancelled' });
    expect(document.querySelector('iframe')).toBeNull();
  });
});
