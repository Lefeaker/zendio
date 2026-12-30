import {
  composeDeviceLocalVaultBindings,
  captureDeviceLocalVaultBindings
} from '@shared/config/deviceLocalVaultBindings';
import { getTestRestUrls } from '../../fixtures/configTestHelpers';
import {
  buildExportDestinationPreview,
  type ExportDestinationSelection
} from '@shared/exportDestination';
import { directoryKey, destinationPreviewKey } from '../../../src/shared/exportDestinationIdentity';
import { ClipPayloadSchema } from '../../../src/shared/schemas/clip.schema';
import { prepareVaultForClip } from '../../../src/background/services/vaultRouterService';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OPTIONS } from '../../../src/shared/config/defaultOptions';
import { resolveClipRoute } from '../../../src/background/application/clipRouteResolver';
import { createVaultWriteSession } from '../../../src/background/services/obsidianWriter';

vi.mock('../../../src/background/services/obsidianWriter', () => ({
  createVaultWriteSession: vi.fn()
}));

beforeEach(() => vi.clearAllMocks());

describe('explicit save destination preflight', () => {
  it.each(['legacy', 'key', 'endpoint', 'renamed', 'duplicate', 'different id'])(
    'requires an active choice before classification or writing after %s',
    async (change) => {
      const row = {
        id: 'default',
        name: 'A',
        vault: 'A',
        apiKey: 'test',
        httpUrl: getTestRestUrls().httpUrl,
        httpsUrl: '',
        localFolderId: 'folder',
        localFolderName: 'Local'
      };
      const base = {
        ...structuredClone(DEFAULT_OPTIONS),
        vaultRouter: { vaults: [row], defaultVaultId: 'default' }
      };
      const stored = captureDeviceLocalVaultBindings(base, 'vaultRouter');
      const payload = { markdown: 'Private note' };
      expect(composeDeviceLocalVaultBindings(base, stored).localFolderReview).toBeUndefined();
      if (change === 'legacy')
        Object.assign(stored.bindings, { default: { folderId: 'folder', folderName: 'Local' } });
      if (change === 'key') row.apiKey = 'changed';
      if (change === 'endpoint') row.httpUrl = getTestRestUrls('new.local').httpUrl;
      if (change === 'renamed') row.name = 'B';
      if (change === 'different id') row.id = 'other';
      if (change === 'duplicate') base.vaultRouter.vaults.push({ ...row, name: 'B' });
      const options = composeDeviceLocalVaultBindings(base, stored);
      const preview = buildExportDestinationPreview({ options, payload });
      expect(preview.id).toBe('');
      expect(preview.options.every((o) => !o.selected)).toBe(true);
      expect(options.vaultRouter?.vaults[0]?.localFolderId).toBeUndefined();
      await expect(prepareVaultForClip(options, payload)).rejects.toThrow('FOLDER_REVIEW');
      await expect(
        resolveClipRoute({
          options,
          payload,
          classification: { status: 'success', topics: [], tags: [] }
        })
      ).rejects.toThrow('FOLDER_REVIEW');
      expect(createVaultWriteSession).not.toHaveBeenCalled();
      const selection: ExportDestinationSelection = { kind: 'vault', vaultId: row.id };
      const explicit = {
        ...selection,
        previewKey: destinationPreviewKey(options, selection, true)
      };
      await expect(
        prepareVaultForClip(options, { ...payload, meta: { exportDestination: explicit } })
      ).resolves.toBeUndefined();
    }
  );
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

  it('stops before opening a writer when URL matching exceeds the scan budget', async () => {
    const options = structuredClone(DEFAULT_OPTIONS);
    options.vaultRouter = {
      vaults: [
        {
          id: 'target',
          name: 'Target',
          vault: 'Target',
          httpsUrl: '',
          httpUrl: '',
          apiKey: 'fixture-key'
        }
      ],
      rules: Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        vaultId: 'target',
        enabled: true,
        priority: 1,
        type: 'url-pattern',
        pattern: 'article-' + i
      }))
    };
    const payload = {
      markdown: 'Note',
      meta: { url: 'https://example.org/?q=' + 'x'.repeat(50000) }
    };
    await expect(
      resolveClipRoute({
        options,
        payload,
        classification: { status: 'success', topics: [], tags: [] }
      })
    ).rejects.toMatchObject({ message: 'VAULT_ROUTING_LIMIT', failureCategory: 'validation' });
    const manual = await resolveClipRoute({
      options,
      payload: { ...payload, meta: { ...payload.meta, exportDestination: { kind: 'downloads' } } },
      classification: { status: 'success', topics: [], tags: [] }
    });
    expect(manual.destination).toBe('downloads');
    expect(createVaultWriteSession).not.toHaveBeenCalled();
  });

  it('keeps automatic Downloads fallback when no explicit target was chosen', async () => {
    const result = await resolveClipRoute({
      options: DEFAULT_OPTIONS,
      payload: { markdown: 'body' },
      classification: { status: 'success', topics: [], tags: [] }
    });
    expect(result.destination).toBe('downloads');
    expect(createVaultWriteSession).not.toHaveBeenCalled();
  });

  it('uses the original routing input and rejects only directory-affecting path changes before opening a writer', async () => {
    const options = structuredClone(DEFAULT_OPTIONS);
    const row = {
      id: 'team',
      name: 'Team',
      vault: 'Team',
      httpsUrl: 'https://team.test',
      httpUrl: '',
      apiKey: 'fixture'
    };
    options.vaultRouter = {
      defaultVaultId: 'other',
      vaults: [row, { ...row, id: 'other' }],
      rules: [
        {
          id: 'pick',
          type: 'keyword',
          pattern: 'original',
          vaultId: row.id,
          enabled: true,
          priority: 1
        }
      ]
    };
    const selected: { kind: 'vault'; vaultId: string } = { kind: 'vault', vaultId: row.id };
    options.templates.article = '{domain}/{slug}.md';
    options.domainMappings = { 'article.test': 'Reading' };
    const routingInput = {
      url: 'https://article.test/a',
      domain: 'article.test',
      title: 'Original',
      content: 'body',
      type: 'article'
    };
    const payload = ClipPayloadSchema.parse({
      markdown: 'Generated note',
      title: 'Generated',
      meta: {
        url: routingInput.url,
        exportDestination: {
          ...selected,
          routingInput,
          previewKey: destinationPreviewKey(options, selected, false),
          directoryKey: directoryKey('Reading/file.md')
        }
      }
    });
    const route = () =>
      resolveClipRoute({
        options,
        payload,
        classification: { status: 'success', topics: [], tags: [] }
      });
    await expect(prepareVaultForClip(options, payload)).resolves.toBeUndefined();
    options.domainMappings['article.test'] = 'Shared';
    await expect(route()).rejects.toThrow('VAULT_DESTINATION_UNAVAILABLE');
    options.domainMappings['article.test'] = 'Reading';
    options.templates.article = 'Shared/{title}.md';
    await expect(route()).rejects.toThrow('VAULT_DESTINATION_UNAVAILABLE');
    expect(createVaultWriteSession).not.toHaveBeenCalled();
    options.templates.article = '{domain}/copy-{title}.md';
    options.domainMappings['other.test'] = 'Elsewhere';
    await expect(route()).resolves.toMatchObject({
      destination: 'vault',
      filePath: 'Reading/copy-Generated.md'
    });
    expect(createVaultWriteSession).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'rejects a delayed message after replacing a same-ID destination (manual=%s)',
    async (manual) => {
      const options = structuredClone(DEFAULT_OPTIONS);
      const row = {
        id: 'research',
        name: 'Research',
        vault: 'Notes',
        httpsUrl: 'https://example.test',
        httpUrl: '',
        apiKey: 'fixture-key'
      };
      options.vaultRouter = { vaults: [row], rules: [] };
      const selected: { kind: 'vault'; vaultId: string } = { kind: 'vault', vaultId: row.id };
      const exportDestination = {
        ...selected,
        previewKey: destinationPreviewKey(options, selected, manual)
      };
      const payload = ClipPayloadSchema.parse({
        markdown: 'Note',
        meta: { exportDestination, url: 'https://original.test/page' }
      });
      expect(payload.meta?.exportDestination).toEqual(exportDestination);
      expect(JSON.stringify(payload)).not.toContain(row.apiKey);
      await expect(prepareVaultForClip(options, payload)).resolves.toBeUndefined();
      options.vaultRouter.rules = [
        {
          id: 'late',
          priority: 1,
          vaultId: row.id,
          type: 'domain',
          pattern: 'example.org',
          enabled: true
        }
      ];
      await expect(prepareVaultForClip(options, payload)).resolves.toBeUndefined();
      options.vaultRouter.vaults.push({ ...row, id: 'other' });
      options.vaultRouter.rules[0].pattern = 'original.test';
      options.vaultRouter.rules[0].vaultId = 'other';
      if (manual) await expect(prepareVaultForClip(options, payload)).resolves.toBeUndefined();
      else
        await expect(prepareVaultForClip(options, payload)).rejects.toThrow(
          'VAULT_DESTINATION_UNAVAILABLE'
        );
      options.vaultRouter.rules = [];
      options.vaultRouter.vaults.push({
        ...row,
        id: row.id + '~legacy-duplicate-2',
        vault: 'Other'
      });
      await expect(prepareVaultForClip(options, payload)).rejects.toThrow(
        'VAULT_DESTINATION_UNAVAILABLE'
      );
      expect(destinationPreviewKey(options, selected, false)).toBeUndefined();
      const confirmed = destinationPreviewKey(options, selected, true);
      expect(confirmed).toBeDefined();
      const reselected = ClipPayloadSchema.parse({
        markdown: 'Note',
        meta: { exportDestination: { ...selected, previewKey: confirmed } }
      });
      await expect(prepareVaultForClip(options, reselected)).resolves.toBeUndefined();
      options.vaultRouter.vaults.pop();
      row.httpsUrl = 'https://replacement.test';
      await expect(prepareVaultForClip(options, payload)).rejects.toThrow(
        'VAULT_DESTINATION_UNAVAILABLE'
      );
      await expect(
        resolveClipRoute({
          options,
          payload,
          classification: { status: 'success', topics: [], tags: [] }
        })
      ).rejects.toThrow('VAULT_DESTINATION_UNAVAILABLE');
      expect(createVaultWriteSession).not.toHaveBeenCalled();
    }
  );
});
