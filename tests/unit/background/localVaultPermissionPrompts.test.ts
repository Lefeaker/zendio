import { afterEach, describe, expect, it, vi } from 'vitest';
import { testPlatformHarness } from '../../setup/productSetup';

const storageKey = 'ai2ob.localVaultPermissionPromptSuppressions.v1';
const { local } = testPlatformHarness.storage;

async function reloadPrompts() {
  // Recreate service and DI state, keeping only the platform's clone-on-read/write storage.
  vi.resetModules();
  const { registerService, TOKENS } = await import('../../../src/shared/di');
  registerService(TOKENS.platformServices, () => ({ storage: testPlatformHarness.storage }));
  return import('../../../src/background/services/localVaultPermissionPrompts');
}

describe('local vault permission prompt suppressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('remembers a folder across reloads and clears only that folder', async () => {
    const prompts = await reloadPrompts();
    expect(await prompts.isLocalVaultPermissionPromptSuppressed('A')).toBe(false);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    await prompts.suppressLocalVaultPermissionPrompt('A');
    expect(await local.get(storageKey)).toEqual({ A: { suppressedAt: 1000 } });

    const reopened = await reloadPrompts();
    expect(await reopened.isLocalVaultPermissionPromptSuppressed('A')).toBe(true);
    expect(await reopened.isLocalVaultPermissionPromptSuppressed('B')).toBe(false);
    now.mockReturnValue(2000);
    await reopened.suppressLocalVaultPermissionPrompt('B');
    expect(await local.get(storageKey)).toEqual({
      A: { suppressedAt: 1000 },
      B: { suppressedAt: 2000 }
    });
    await reopened.clearLocalVaultPermissionPromptSuppression('A');
    expect(await local.get(storageKey)).toEqual({ B: { suppressedAt: 2000 } });

    const afterClear = await reloadPrompts();
    expect(await afterClear.isLocalVaultPermissionPromptSuppressed('A')).toBe(false);
    expect(await afterClear.isLocalVaultPermissionPromptSuppressed('B')).toBe(true);
  });

  it('does not rewrite storage when clearing an absent or unspecified folder', async () => {
    const prompts = await reloadPrompts();
    await local.set(storageKey, { A: { suppressedAt: 42 } });
    const write = vi.spyOn(local, 'set');
    await prompts.clearLocalVaultPermissionPromptSuppression(undefined);
    await prompts.clearLocalVaultPermissionPromptSuppression('B');
    expect(write).not.toHaveBeenCalled();
    expect(await local.get(storageKey)).toEqual({ A: { suppressedAt: 42 } });
  });

  it('propagates a failed read without replacing other saved choices', async () => {
    const prompts = await reloadPrompts();
    await local.set(storageKey, { A: { suppressedAt: 42 } });
    const failure = new Error('storage read failed');
    vi.spyOn(local, 'get').mockRejectedValueOnce(failure);
    await expect(prompts.suppressLocalVaultPermissionPrompt('B')).rejects.toBe(failure);
    expect(await local.get(storageKey)).toEqual({ A: { suppressedAt: 42 } });
  });

  it('preserves the last committed choices when suppression or clearing fails', async () => {
    const prompts = await reloadPrompts();
    await local.set(storageKey, { A: { suppressedAt: 42 } });
    const failure = new Error('storage write failed');
    vi.spyOn(local, 'set').mockRejectedValue(failure);
    await expect(prompts.suppressLocalVaultPermissionPrompt('B')).rejects.toBe(failure);
    await expect(prompts.clearLocalVaultPermissionPromptSuppression('A')).rejects.toBe(failure);
    expect(await local.get(storageKey)).toEqual({ A: { suppressedAt: 42 } });
    const reopened = await reloadPrompts();
    expect(await reopened.isLocalVaultPermissionPromptSuppressed('A')).toBe(true);
    expect(await reopened.isLocalVaultPermissionPromptSuppressed('B')).toBe(false);
  });
});
