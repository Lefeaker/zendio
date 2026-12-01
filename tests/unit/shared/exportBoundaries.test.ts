import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS } from '../../../src/shared/config/defaultOptions';
import {
  buildExportDestinationPreview,
  exportDestinationId,
  parseExportDestinationId,
  resolveExportPath,
  toDownloadsFilename
} from '../../../src/shared/exportDestination';
import type { ExportDestinationSelection } from '../../../src/shared/exportDestination';
import { generateClipperTitle } from '../../../src/content/clipper/utils/datetime';
import { selectVaultForClip } from '../../../src/background/services/vaultRouterService';
import { VaultRouterConfigSchema } from '../../../src/shared/schemas/vault.schema';
import { ClipMetaSchema } from '../../../src/shared/schemas/clip.schema';
import { getTestRestUrls } from '../../fixtures/configTestHelpers';

describe('export filename and destination boundaries', () => {
  it('separates same-second new fragment intents and keeps a retry path stable', () => {
    const now = new Date('2026-11-15T10:00:00');
    const paths = ['op_fragment1', 'op_fragment2', 'op_fragment1'].map((operationId) =>
      resolveExportPath(DEFAULT_OPTIONS.templates, {
        type: 'clipper',
        markdown: 'body',
        title: generateClipperTitle('A'.repeat(180), now, operationId),
        meta: { operationId, exportStartedAt: now.getTime() }
      })
    );
    expect(paths[0]).not.toBe(paths[1]);
    expect(paths[0]).toBe(paths[2]);
    expect(paths[0]).toMatch(/10_00_00-op_fragment1\.md$/u);
  });

  it.each([
    'Articles/{title}-{HHmmss}.md',
    'Articles/{yyyy}-{slug}-{HHmmss}.md',
    'Articles/{title}_{slug}-{HHmmss}.md'
  ])('fits the complete template and retains its timestamp: %s', (template) => {
    const names = [0, 1].map((second) => {
      const resolved = resolveExportPath(
        { ...DEFAULT_OPTIONS.templates, article: template },
        {
          type: 'article',
          markdown: 'body',
          title: 'Literal $& {yyyy} ' + '汉😀'.repeat(180),
          meta: { exportStartedAt: new Date(2026, 10, 15, 10, 0, second).getTime() }
        }
      );
      const name = resolved.split('/').at(-1);
      expect(name?.length).toBeLessThanOrEqual(180);
      expect(toDownloadsFilename(resolved)).toBe(name);
      expect(() => encodeURI(resolved)).not.toThrow();
      expect(name).toMatch(/-10000[01]\.md$/u);
      return name;
    });
    expect(new Set(names).size).toBe(2);
  });

  it('rejects an impossible fixed template instead of silently cutting its suffix', () => {
    expect(() =>
      resolveExportPath(
        { ...DEFAULT_OPTIONS.templates, article: 'a'.repeat(181) + '.md' },
        {
          markdown: 'body',
          title: 'title',
          type: 'article'
        }
      )
    ).toThrow('NOTE_PATH_SEGMENT_TOO_LONG');
  });

  it.each(['downloads', 'default-vault', 'primary-vault', 'vault:downloads', '汉 / % vault'])(
    'round-trips a real vault id independently of built-in destinations: %s',
    (id) => {
      const options = structuredClone(DEFAULT_OPTIONS);
      options.vaultRouter = {
        defaultVaultId: id,
        vaults: [
          {
            id,
            name: 'Chosen',
            vault: 'Chosen',
            httpsUrl: getTestRestUrls('chosen.vault.test').httpsUrl,
            httpUrl: '',
            apiKey: 'fixture-key-1234'
          }
        ]
      };
      expect(VaultRouterConfigSchema.safeParse(options.vaultRouter).success).toBe(true);
      const preview = buildExportDestinationPreview({ options, payload: { markdown: 'body' } });
      const selection = parseExportDestinationId(preview.id);
      expect(selection).toEqual({ kind: 'vault', vaultId: id });
      expect(new Set(preview.options.map((option) => option.id)).size).toBe(preview.options.length);
      expect(ClipMetaSchema.parse({ exportDestination: selection }).exportDestination).toEqual(
        selection
      );
      options.vaultRouter = { vaults: [] };
      expect(() =>
        selectVaultForClip(options, { markdown: 'body', meta: { exportDestination: selection } })
      ).toThrow('VAULT_DESTINATION_UNAVAILABLE');
    }
  );

  it('keeps explicit primary REST distinct from a same-named real vault', () => {
    const options = structuredClone(DEFAULT_OPTIONS);
    options.rest = { ...options.rest, vault: 'Primary', apiKey: 'fixture-key-1234' };
    options.vaultRouter = {
      vaults: [
        {
          id: 'primary-vault',
          name: 'Other',
          vault: 'Other',
          httpsUrl: getTestRestUrls('other.vault.test').httpsUrl,
          httpUrl: '',
          apiKey: 'other-key-1234'
        }
      ]
    };
    const selection: ExportDestinationSelection = { kind: 'primary-vault' };
    const preview = buildExportDestinationPreview({
      options,
      payload: { markdown: 'body' },
      selection
    });
    expect(parseExportDestinationId(preview.id)).toEqual(selection);
    expect(exportDestinationId(selection)).not.toBe(
      exportDestinationId({ kind: 'vault', vaultId: 'primary-vault' })
    );
    expect(ClipMetaSchema.parse({ exportDestination: selection }).exportDestination).toEqual(
      selection
    );
    expect(
      selectVaultForClip(options, { markdown: 'body', meta: { exportDestination: selection } })
        .restConfig.vault
    ).toBe('Primary');
  });
});
