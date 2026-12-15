import { expect, it, vi } from 'vitest';
import { configProvider } from '@shared/config';

it(
  'keeps malformed and portless REST URLs intact in the offset preview vaults',
  { meta: { watch: 'yaml-url' } },
  async () => {
    const httpsUrl = 'not a URL';
    const httpUrl = 'http://localhost';
    const defaults = configProvider.getRestDefaults();
    const getRest = vi.spyOn(configProvider, 'getRestDefaults').mockReturnValue({
      ...defaults,
      httpsUrl,
      httpUrl
    });
    try {
      const { storageContent } = await import('@options/stitch/content/yamlContent');
      const offsetVaults = storageContent.vaults.slice(2);
      expect(offsetVaults.map(({ https, http }) => [https, http])).toEqual([
        [httpsUrl, httpUrl],
        [httpsUrl, httpUrl]
      ]);
    } finally {
      getRest.mockRestore();
    }
  }
);
