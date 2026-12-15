import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { RestClient, RestConnection } from '@shared/interfaces/restClient';
import {
  ChromeOptionsRepository,
  ChromeYamlRepository,
  createFetchRestClient
} from '../../../src/infrastructure';
import { repositoryContainer } from '@shared/di/serviceRegistry';
import { DI_TOKENS } from '@shared/di/tokens';
import { testPlatformHarness } from '../../setup/productSetup';

const resetHarnessStorage = (): void => {
  const syncStorage = testPlatformHarness.storage
    .sync as typeof testPlatformHarness.storage.sync & {
    resetAll?: () => void;
  };
  syncStorage.resetAll?.();
};

describe('Product test environment', () => {
  const initialOptions = repositoryContainer.resolve(DI_TOKENS.IOptionsRepository);

  it('renews the import-time repository for each test without mounting Options assets', () => {
    const options = repositoryContainer.resolve(DI_TOKENS.IOptionsRepository);
    expect(options).not.toBe(initialOptions);
    expect(repositoryContainer.resolve(DI_TOKENS.IOptionsRepository)).toBe(options);
    expect(repositoryContainer.has(DI_TOKENS.INavigationRepository)).toBe(false);
    expect(globalThis.chrome.runtime).toBeDefined();
    expect(globalThis.HTMLElement).toBeDefined();
    expect(globalThis).not.toHaveProperty('__AIIINOB_TEST_STITCH_ASSETS__');
  });
});

describe('Business Interfaces', () => {
  beforeEach(() => {
    testPlatformHarness.configure();
    resetHarnessStorage();
  });

  describe('RestClient Interface', () => {
    it('should create FetchRestClient instance', () => {
      const mockFetch = vi.fn();
      const client = createFetchRestClient(mockFetch);
      expect(client).toBeDefined();
      expect(typeof client.writeFile).toBe('function');
    });

    it('should implement RestClient contract', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        text: () => Promise.resolve('success')
      });

      const client: RestClient = createFetchRestClient(mockFetch);

      const config: RestConnection = {
        baseUrl: 'https://test.com',
        vault: 'test-vault',
        apiKey: 'test-key'
      };

      await expect(client.writeFile(config, 'test.md', 'content')).resolves.toBeUndefined();
      expect(mockFetch).toHaveBeenCalled();
    });
  });

  describe('Infrastructure repository exports', () => {
    it('exports current typed repository implementations from the infrastructure barrel', () => {
      expect(typeof ChromeOptionsRepository).toBe('function');
      expect(typeof ChromeYamlRepository).toBe('function');
      expect(typeof createFetchRestClient).toBe('function');
    });

    it('does not re-export the legacy OptionsRepository compatibility adapter', async () => {
      const infrastructure = await import('../../../src/infrastructure');

      expect('ChromeSyncOptionsRepository' in infrastructure).toBe(false);
      expect('LegacyOptionsRepositoryAdapter' in infrastructure).toBe(false);
      expect('adaptOptionsRepository' in infrastructure).toBe(false);
      expect('createCompatibilityOptionsRepository' in infrastructure).toBe(false);
    });
  });
});
