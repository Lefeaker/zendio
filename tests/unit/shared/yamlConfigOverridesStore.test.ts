import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OPTIONS } from '@shared/config/defaultOptions';
import type { CompleteOptions } from '@shared/types/options';
import type { YamlConfigOverrides } from '@shared/types/yamlConfig';

let resetStore: (() => void) | undefined;
afterEach(() => {
  resetStore?.();
  resetStore = undefined;
  vi.restoreAllMocks();
});

describe('YAML overrides repository lifecycle', () => {
  it('hydrates after late composition and keeps one live subscription without an early warning', async () => {
    vi.resetModules();
    const [{ repositoryContainer }, { DI_TOKENS }] = await Promise.all([
      import('@shared/di/serviceRegistry'),
      import('@shared/di/tokens')
    ]);
    repositoryContainer.reset();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = await import('@shared/state/yamlConfigOverridesStore');
    resetStore = store.resetYamlConfigOverridesStore;
    await vi.dynamicImportSettled();

    const yamlConfig: YamlConfigOverrides = {
      contentTypes: {
        article: { customFields: [{ name: 'late_field', type: 'text', enabled: true }] }
      }
    };
    const get = vi.fn(() => Promise.resolve({ ...DEFAULT_OPTIONS, yamlConfig }));
    const unsubscribe = vi.fn();
    let notify: ((options: CompleteOptions) => void) | undefined;
    const onChange = vi.fn((callback: (options: CompleteOptions) => void) => {
      notify = callback;
      return unsubscribe;
    });
    repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => ({ get, onChange }));
    store.getYamlConfigOverrides();
    await vi.waitFor(() => expect(store.getYamlConfigOverrides()).toMatchObject(yamlConfig));
    expect(get).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledOnce();
    const next: YamlConfigOverrides = {
      contentTypes: {
        article: { customFields: [{ name: 'updated_field', type: 'text', enabled: true }] }
      }
    };
    notify?.({ ...DEFAULT_OPTIONS, yamlConfig: next });
    expect(store.getYamlConfigOverrides()).toMatchObject(next);
    expect(warn).not.toHaveBeenCalled();
    store.resetYamlConfigOverridesStore();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it.each(['explicit edit', 'repository change', 'reset'])(
    'does not hydrate an older snapshot after a newer %s',
    async (event) => {
      vi.resetModules();
      const { repositoryContainer } = await import('@shared/di/serviceRegistry');
      const { DI_TOKENS } = await import('@shared/di/tokens');
      repositoryContainer.reset();
      let finish: (options: CompleteOptions) => void = () => {
        throw new Error('missing read');
      };
      const pending = new Promise<CompleteOptions>((resolve) => {
        finish = resolve;
      });
      const unsubscribe = vi.fn();
      const onChange = vi.fn((_callback: (options: CompleteOptions) => void) => unsubscribe);
      repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => ({
        get: () => pending,
        onChange
      }));
      const store = await import('@shared/state/yamlConfigOverridesStore');
      resetStore = store.resetYamlConfigOverridesStore;
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledOnce());
      const change = onChange.mock.calls[0][0];
      const yamlConfig: YamlConfigOverrides = {
        contentTypes: {
          article: { customFields: [{ name: 'current', type: 'text', enabled: true }] }
        }
      };
      const current = { ...DEFAULT_OPTIONS, yamlConfig };
      if (event === 'reset') {
        store.resetYamlConfigOverridesStore();
        expect(unsubscribe).toHaveBeenCalledOnce();
        repositoryContainer.reset();
        change(current);
        expect(store.getYamlConfigOverrides()).toBeNull();
      } else if (event === 'explicit edit') store.setYamlConfigOverrides(yamlConfig);
      else change(current);
      finish(event === 'reset' ? current : DEFAULT_OPTIONS);
      await pending;
      if (event === 'reset') expect(store.getYamlConfigOverrides()).toBeNull();
      else {
        expect(store.getYamlConfigOverrides()).toMatchObject(yamlConfig);
        change(DEFAULT_OPTIONS);
        expect(store.getYamlConfigOverrides()).toBeNull();
      }
    }
  );

  it('still reports a broken registered repository once', async () => {
    vi.resetModules();
    const [{ repositoryContainer }, { DI_TOKENS }] = await Promise.all([
      import('@shared/di/serviceRegistry'),
      import('@shared/di/tokens')
    ]);
    repositoryContainer.reset();
    const failure = new Error('broken registered repository');
    const factory = vi.fn(() => {
      throw failure;
    });
    repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, factory);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = await import('@shared/state/yamlConfigOverridesStore');
    resetStore = store.resetYamlConfigOverridesStore;
    await vi.dynamicImportSettled();
    store.getYamlConfigOverrides();
    store.getYamlConfigOverrides();
    await vi.dynamicImportSettled();
    expect(factory).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      '[yamlConfigOverridesStore] Options repository unavailable:',
      failure
    );
  });
});
