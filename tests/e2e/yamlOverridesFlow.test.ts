/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageAreaService } from '../../src/platform/interfaces/storage';
import type { PlatformServices } from '../../src/platform/types';
import type { DownloadsService } from '../../src/platform/interfaces/downloads';
import type { StoredOptions } from '../../src/shared/types/options';
import { registerService, resetGlobalRegistry, TOKENS } from '../../src/shared/di';
import { repositoryContainer } from '../../src/shared/di/serviceRegistry';
import { DI_TOKENS } from '../../src/shared/di/tokens';
import { OptionsMutationClient } from '../../src/infrastructure/repositories/OptionsMutationClient';
import { DEFAULT_OPTIONS } from '../../src/shared/config/defaultOptions';
import { createOptionsMutationSuccessResponse } from '../../src/shared/types/optionsMutationMessages';
import {
  getYamlConfigOverrides,
  resetYamlConfigOverridesStore,
  subscribeYamlConfigOverrides
} from '../../src/shared/state/yamlConfigOverridesStore';
import { ChromeOptionsRepository } from '../../src/infrastructure/repositories/ChromeOptionsRepository';
import {
  createBackgroundOptionsRepository,
  createOptionsMutationCoordinator
} from '../../src/background/services/optionsMutationCoordinator';
import type { OptionsStore } from '../../src/options/state/types';
import { createTestPlatformHarness } from '../utils/platformTestHarness';
import { generateYamlFrontMatter } from '../../src/shared/utils/yamlGenerator';

const mockDownloads: DownloadsService = {
  download() {
    return Promise.resolve({ state: 'simulated' });
  }
};

describe('YAML overrides integration flow', () => {
  let syncArea: StorageAreaService;
  let optionsStore: OptionsStore;
  let harness: ReturnType<typeof createTestPlatformHarness>;

  beforeEach(async () => {
    harness = createTestPlatformHarness();
    const storageService = harness.storage;
    syncArea = storageService.sync;

    const platformServices: PlatformServices = {
      ...harness,
      downloads: mockDownloads,
      fileSystemAccess: {
        isSupported: () => false,
        chooseDirectory: () =>
          Promise.reject(new Error('File System Access unavailable in tests.')),
        queryPermission: () => Promise.resolve('unsupported'),
        ensurePermission: () => Promise.resolve('unsupported'),
        matchesFile: () => Promise.reject(new Error('File System Access unavailable in tests.')),
        writeFile: () => Promise.reject(new Error('File System Access unavailable in tests.')),
        removeDirectory: () => Promise.resolve(undefined)
      }
    };

    resetGlobalRegistry();
    registerService(TOKENS.platformServices, () => platformServices);
    repositoryContainer.reset();
    const rawOptionsRepository = new ChromeOptionsRepository(storageService);
    const optionsMutationCoordinator = createOptionsMutationCoordinator(rawOptionsRepository, {
      createOperationId: () => 'yaml-overrides-e2e',
      yieldAfterWrite: () => Promise.resolve()
    });
    const optionsRepository = createBackgroundOptionsRepository(
      rawOptionsRepository,
      optionsMutationCoordinator
    );
    repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => optionsRepository);
    optionsStore = (await import('../../src/options/state/optionsStore')).optionsStore;
    optionsStore.reset();
  });

  afterEach(() => {
    optionsStore.reset();
    resetYamlConfigOverridesStore();
    vi.restoreAllMocks();
    repositoryContainer.reset();
    harness.reset();
    resetGlobalRegistry();
  });

  it.each(['before', 'after'])(
    'keeps acknowledged YAML when the storage event arrives %s the initial notification',
    async (order) => {
      resetYamlConfigOverridesStore();
      repositoryContainer.reset();
      const reader = new ChromeOptionsRepository(harness.storage);
      const client = new OptionsMutationClient(reader, harness.messaging);
      repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => client);
      const config = (name: string): NonNullable<StoredOptions['yamlConfig']> => ({
        contentTypes: {
          article: { customFields: [{ name, type: 'text', enabled: true }] }
        }
      });
      const current = { ...DEFAULT_OPTIONS, yamlConfig: config('current') };
      harness.messaging.setHandler((message) => {
        if (!message || typeof message !== 'object' || !('requestId' in message)) {
          throw new Error('Expected an options mutation');
        }
        return Promise.resolve(
          createOptionsMutationSuccessResponse(String(message.requestId), {
            snapshot: current,
            operationId: 'save',
            rawSignature: 'saved',
            didWrite: true
          })
        );
      });

      // Hold both the explicit read and the repository's initial notification.
      let release = () => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const initialRead = async () => {
        await hold;
        return { yamlConfig: config('previous') };
      };
      const reads = vi
        .spyOn(syncArea, 'get')
        .mockImplementationOnce(initialRead)
        .mockImplementationOnce(initialRead);
      const seen: string[] = [];
      const stopYaml = subscribeYamlConfigOverrides((value) => {
        const name = value?.contentTypes?.article?.customFields?.[0]?.name;
        if (name) seen.push(name);
      });
      const stopStore = optionsStore.subscribe(() => undefined);
      const notified = vi.fn();
      const stopObserver = client.onChange(notified);
      try {
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
        await optionsStore.save([{ path: ['yamlConfig'], value: current.yamlConfig }]);
        expect(getYamlConfigOverrides()).toMatchObject(current.yamlConfig);
        if (order === 'before') await syncArea.set('options', current);
        release();
        await vi.waitFor(() => expect(notified).toHaveBeenCalledOnce());
        expect(getYamlConfigOverrides()).toMatchObject(current.yamlConfig);
        expect(optionsStore.snapshot()?.yamlConfig).toMatchObject(current.yamlConfig);
        expect(seen).not.toContain('previous');
        if (order === 'after') await syncArea.set('options', current);
        await syncArea.set('options', { yamlConfig: config('external') });
        await vi.waitFor(() => {
          expect(getYamlConfigOverrides()).toMatchObject(config('external'));
          expect(optionsStore.snapshot()?.yamlConfig).toMatchObject(config('external'));
        });
      } finally {
        release();
        stopObserver();
        stopStore();
        stopYaml();
      }
    }
  );

  it('persists YAML overrides and applies them during export', async () => {
    const overrides: StoredOptions = {
      yamlConfig: {
        contentTypes: {
          article: {
            customFields: [
              { name: 'review_notes', type: 'text', enabled: true, valuePath: 'meta.reviewNotes' }
            ],
            domainOverrides: {
              '*.example.com': [
                { name: 'tags', type: 'array', enabled: true, defaultValue: ['custom-tag'] }
              ]
            }
          }
        }
      }
    };

    await optionsStore.save([{ path: ['yamlConfig'], value: overrides.yamlConfig ?? null }]);

    const persisted = await syncArea.get<StoredOptions>('options');
    expect(persisted?.yamlConfig?.contentTypes?.article?.customFields?.[0]?.isCustom).toBe(true);

    const frontMatter = generateYamlFrontMatter(
      'article',
      {
        type: 'article',
        title: 'Deep Dive',
        url: 'https://news.example.com/deep-dive',
        clipped_at: '2024-11-11T10:00:00Z',
        meta: {
          reviewNotes: 'Double-check statistics section'
        }
      },
      { domain: 'news.example.com' }
    );

    expect(frontMatter).toContain('review_notes: "Double-check statistics section"');
    expect(frontMatter).toContain('tags: ["custom-tag"]');
  });
});
