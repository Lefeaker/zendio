import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OPTIONS } from '../../../src/shared/config/defaultOptions';
import { resolveClipRoute } from '../../../src/background/application/clipRouteResolver';
import { createVaultWriteSession } from '../../../src/background/services/obsidianWriter';

vi.mock('../../../src/background/services/obsidianWriter', () => ({
  createVaultWriteSession: vi.fn()
}));

beforeEach(() => vi.clearAllMocks());

describe('explicit save destination preflight', () => {
  it.each(['removed', 'disabled', 'unconfigured', 'empty-router', 'default-vault'])(
    'does not start any write session for %s',
    async (kind) => {
      const options = structuredClone(DEFAULT_OPTIONS);
      options.rest.apiKey = '';
      options.vaultRouter = {
        defaultVaultId: 'fallback',
        vaults:
          kind === 'empty-router'
            ? []
            : [
                {
                  id: 'fallback',
                  name: 'Fallback',
                  vault: 'Fallback',
                  httpsUrl: '',
                  httpUrl: '',
                  apiKey: 'fixture-key'
                },
                ...(kind === 'disabled' || kind === 'unconfigured'
                  ? [
                      {
                        id: 'requested',
                        name: 'Requested',
                        vault: 'Requested',
                        httpsUrl: '',
                        httpUrl: '',
                        apiKey: '',
                        enabled: kind !== 'disabled'
                      }
                    ]
                  : [])
              ]
      };
      await expect(
        resolveClipRoute({
          options,
          payload: {
            markdown: 'Keep this note',
            meta: {
              exportDestination: {
                kind: 'vault',
                vaultId: kind === 'default-vault' ? 'default-vault' : 'requested'
              }
            }
          },
          classification: { status: 'success', topics: [], tags: [] }
        })
      ).rejects.toMatchObject({
        message: 'VAULT_DESTINATION_UNAVAILABLE',
        failureCategory: 'validation'
      });
      expect(createVaultWriteSession).not.toHaveBeenCalled();
    }
  );

  it('keeps automatic Downloads fallback when no explicit target was chosen', async () => {
    const result = await resolveClipRoute({
      options: DEFAULT_OPTIONS,
      payload: { markdown: 'body' },
      classification: { status: 'success', topics: [], tags: [] }
    });
    expect(result.destination).toBe('downloads');
    expect(createVaultWriteSession).not.toHaveBeenCalled();
  });
});
