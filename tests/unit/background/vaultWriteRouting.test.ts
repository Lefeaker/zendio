import { expect, it, vi } from 'vitest';
import { mergeOptions } from '../../../src/shared/config/optionsMerger';
import { FetchRestClient } from '../../../src/infrastructure/restClient';
import { resolveClipRoute } from '../../../src/background/application/clipRouteResolver';
import { createRestCandidates } from '../../../src/background/utils/restCandidates';
import { hasRestWriteTarget } from '../../../src/shared/vaultConnection';

const platform = vi.hoisted(() => ({ restClient: undefined as FetchRestClient | undefined }));
vi.mock('@shared/di', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/di')>()),
  getService: () => platform
}));
vi.mock('../../../src/background/services/analyticsEvents', () => ({
  trackUsageEvent: () => undefined
}));

it('preserves a legacy primary REST endpoint through the options merge', () => {
  const options = mergeOptions({
    rest: { baseUrl: 'https://legacy-vault.example', vault: 'Old', apiKey: 'synthetic-legacy-key' }
  });
  expect(createRestCandidates(options.rest, 'Note.md').map((candidate) => candidate.url)).toEqual([
    'https://legacy-vault.example/vault/Note.md'
  ]);
});

it('preserves intentionally cleared endpoints without treating the required base URL as a target', () => {
  const rest = mergeOptions({
    rest: {
      baseUrl: 'https://historical-vault.example',
      httpsUrl: '',
      httpUrl: '',
      apiKey: 'synthetic-legacy-key',
      vault: 'Local',
      localFolderId: 'folder-local'
    }
  }).rest;
  expect(rest.baseUrl).toBe('https://historical-vault.example');
  expect(rest).toMatchObject({ httpsUrl: '', httpUrl: '', localFolderId: 'folder-local' });
  expect(hasRestWriteTarget(rest)).toBe(false);
  expect(createRestCandidates(rest, 'Note.md')).toEqual([]);
});

it('does not retry an explicit vault write at the default vault address', async () => {
  const first = {
    id: 'default-vault',
    name: 'Work',
    vault: 'Work',
    httpsUrl: 'https://work-vault.example',
    httpUrl: 'http://work-vault.example',
    apiKey: 'synthetic-work-key',
    isDefault: true
  };
  const second = {
    id: 'research-vault',
    name: 'Research',
    vault: 'Research',
    httpsUrl: 'https://research-vault.example',
    httpUrl: '',
    apiKey: 'synthetic-research-key'
  };
  const options = mergeOptions({
    rest: { baseUrl: first.httpsUrl, ...first },
    vaultRouter: { vaults: [first, second], defaultVaultId: first.id },
    templates: { article: 'Clippings/{title}.md' }
  });
  const attempts: string[] = [];
  platform.restClient = new FetchRestClient((target, request) => {
    const url = new URL(String(target));
    expect(request?.method).toBe('PUT');
    expect(request?.body).toBe('# synthetic article');
    attempts.push(url.origin);
    return Promise.resolve(
      new Response(null, { status: url.hostname === 'work-vault.example' ? 200 : 503 })
    );
  });
  const route = await resolveClipRoute({
    options,
    payload: {
      markdown: '# synthetic article',
      type: 'article',
      title: 'Audit fixture',
      meta: { exportDestination: { kind: 'vault', vaultId: second.id } }
    },
    classification: { status: 'fallback', fallbackReason: 'disabled', tags: [], topics: [] }
  });
  expect(route.destination).toBe('vault');
  if (route.destination !== 'vault') throw new Error('Expected a vault');
  expect(route.vault?.id).toBe(second.id);
  await expect(
    route.writeSession.writeMarkdown(route.filePath, route.prepared.markdown)
  ).rejects.toBeDefined();
  expect(attempts).toEqual([second.httpsUrl]);
});
