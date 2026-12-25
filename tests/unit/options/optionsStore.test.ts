import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IOptionsRepository } from '@shared/repositories';
import type { CompleteOptions } from '@shared/types/options';
import { DEFAULT_OPTIONS } from '@shared/config/defaultOptions';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('optionsStore sanitization', () => {
  const onChangeMock = vi.fn<(...args: [(_: CompleteOptions) => void]) => () => void>(
    () => () => {}
  );
  const patchMock = vi.fn<IOptionsRepository['patch']>().mockResolvedValue(clone(DEFAULT_OPTIONS));
  const replaceMock = vi
    .fn<(...args: [CompleteOptions]) => Promise<CompleteOptions>>()
    .mockImplementation((options) => Promise.resolve(options));
  const getMock = vi.fn<(...args: []) => Promise<CompleteOptions>>();

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    getMock.mockResolvedValue(clone(DEFAULT_OPTIONS));
  });

  async function setupStore() {
    const { repositoryContainer } = await import('../../../src/shared/di/serviceRegistry');
    const { DI_TOKENS } = await import('../../../src/shared/di/tokens');
    repositoryContainer.reset();
    repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => ({
      get: getMock,
      patch: patchMock,
      replace: replaceMock,
      onChange: onChangeMock
    }));
    const store = await import('../../../src/options/state/optionsStore');
    store.reset();
    const { getYamlConfigOverrides } =
      await import('../../../src/shared/state/yamlConfigOverridesStore');
    return { ...store, getYamlConfigOverrides };
  }

  const previous: CompleteOptions = {
    ...DEFAULT_OPTIONS,
    interfaceTheme: 'light',
    yamlConfig: {
      contentTypes: {
        article: { customFields: [{ name: 'previous', type: 'text', enabled: true }] }
      }
    }
  };
  const current: CompleteOptions = {
    ...DEFAULT_OPTIONS,
    interfaceTheme: 'dark',
    yamlConfig: {
      contentTypes: {
        article: {
          customFields: [{ name: 'current', type: 'text', enabled: true, isCustom: true }]
        }
      }
    }
  };

  it.each(['earlier', 'later'])(
    'publishes only the newest overlapping read when it finishes %s',
    async (order) => {
      const { optionsStore, getYamlConfigOverrides } = await setupStore();
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      getMock
        .mockImplementationOnce(async () => {
          if (order === 'earlier') await held;
          return previous;
        })
        .mockImplementationOnce(async () => {
          if (order === 'later') await held;
          return current;
        });
      const first = optionsStore.load();
      const last = optionsStore.load();
      if (order === 'earlier') await last;
      release();
      const [a, b] = await Promise.all([first, last]);
      expect(a).toEqual(current);
      expect(b).toEqual(current);
      expect(a).not.toBe(b);
      expect(optionsStore.snapshot()).toEqual(current);
      expect(getYamlConfigOverrides()).toEqual(current.yamlConfig);
      expect(patchMock).not.toHaveBeenCalled();
    }
  );

  it.each(['reset', 'clear'])('does not resurrect an in-flight read after %s', async (action) => {
    const { optionsStore, getYamlConfigOverrides } = await setupStore();
    getMock.mockResolvedValueOnce(previous);
    const pending = optionsStore.load();
    if (action === 'reset') optionsStore.reset();
    else optionsStore.replace(null);
    await expect(pending).rejects.toThrow('OPTIONS_LOAD_INVALIDATED');
    expect(optionsStore.snapshot()).toBeNull();
    expect(getYamlConfigOverrides()).toBeNull();
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('ignores a delayed read after an equal save acknowledgement without a storage event', async () => {
    const { optionsStore, getYamlConfigOverrides } = await setupStore();
    optionsStore.replace(current);
    let release = () => {};
    getMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(previous);
        })
    );
    patchMock.mockResolvedValueOnce(current);
    const pending = optionsStore.load();
    try {
      await optionsStore.save([{ path: ['interfaceTheme'], value: 'dark' }]);
      release();
      await expect(pending).resolves.toEqual(current);
      expect(getYamlConfigOverrides()).toEqual(current.yamlConfig);
      expect(patchMock).toHaveBeenCalledOnce();
    } finally {
      release();
    }
  });

  it('keeps a newer notification during migration writeback and drops the late notice', async () => {
    const { optionsStore, getYamlConfigOverrides, consumeYamlMigrationNotice } = await setupStore();
    const stop = optionsStore.subscribe(() => undefined);
    const notify = onChangeMock.mock.lastCall?.[0];
    let release = () => {};
    patchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(previous);
        })
    );
    getMock.mockResolvedValueOnce(previous);
    const pending = optionsStore.load();
    try {
      await vi.waitFor(() => expect(patchMock).toHaveBeenCalledOnce());
      notify?.(current);
      expect(optionsStore.snapshot()).toEqual(current);
      release();
      await expect(pending).resolves.toEqual(current);
      expect(optionsStore.snapshot()).toEqual(current);
      expect(getYamlConfigOverrides()).toEqual(current.yamlConfig);
      expect(consumeYamlMigrationNotice()).toBeNull();
    } finally {
      release();
      stop();
    }
  });

  it('leaves published YAML and settings unchanged on failed writeback', async () => {
    const { optionsStore, getYamlConfigOverrides, consumeYamlMigrationNotice } = await setupStore();
    optionsStore.replace(current);
    getMock.mockResolvedValueOnce(previous);
    patchMock.mockRejectedValueOnce(new Error('OPTIONS_MUTATION_REJECTED'));
    await expect(optionsStore.load()).rejects.toThrow('OPTIONS_MUTATION_REJECTED');
    expect(optionsStore.snapshot()).toEqual(current);
    expect(getYamlConfigOverrides()).toEqual(current.yamlConfig);
    expect(consumeYamlMigrationNotice()).toBeNull();
  });

  it('drops malformed vaultRouter and normalizes yamlConfig during load', async () => {
    const { optionsStore } = await setupStore();

    const loaded = clone(DEFAULT_OPTIONS);
    (loaded as Record<string, unknown>).vaultRouter = { vaults: [{ id: 'broken' }] };
    (loaded as Record<string, unknown>).yamlConfig = {
      contentTypes: {
        article: {
          fields: [
            { name: 'title', type: 'text', enabled: 'true' },
            { name: '', type: 'text', enabled: true }
          ]
        }
      }
    };
    getMock.mockResolvedValue(loaded);
    patchMock.mockResolvedValueOnce({
      ...DEFAULT_OPTIONS,
      yamlConfig: {
        contentTypes: {
          article: {
            fields: [{ name: 'title', type: 'text', enabled: true }]
          }
        }
      }
    });

    const result = await optionsStore.load();

    expect(result.vaultRouter).toBeUndefined();
    expect(result.yamlConfig?.contentTypes?.article?.fields).toEqual([
      { name: 'title', type: 'text', enabled: true }
    ]);
    const expected = [
      {
        path: ['yamlConfig'],
        value: {
          contentTypes: {
            article: {
              fields: [{ name: 'title', type: 'text', enabled: true }]
            }
          }
        }
      }
    ];
    expect(patchMock).toHaveBeenCalledWith(expected, expected);
  });

  it('clears snapshot on replace(null) and notifies subscribers with undefined', async () => {
    const { optionsStore } = await setupStore();
    const listener = vi.fn();
    const unsubscribe = optionsStore.subscribe(listener);

    optionsStore.replace({ ...clone(DEFAULT_OPTIONS) });
    optionsStore.replace(null);

    expect(optionsStore.snapshot()).toBeNull();
    expect(listener).toHaveBeenLastCalledWith(undefined);
    unsubscribe();
  });

  it('sends only caller-owned patches and returns the verified repository snapshot', async () => {
    const { optionsStore } = await setupStore();

    const acknowledged = clone(DEFAULT_OPTIONS);
    acknowledged.rest.baseUrl = 'https://options.example.com/';
    patchMock.mockResolvedValueOnce(acknowledged);

    const result = await optionsStore.save([
      {
        path: ['rest', 'baseUrl'],
        value: 'https://options.example.com/'
      }
    ]);

    expect(patchMock).toHaveBeenCalledTimes(1);
    expect(patchMock).toHaveBeenCalledWith([
      {
        path: ['rest', 'baseUrl'],
        value: 'https://options.example.com/'
      }
    ]);
    expect(result).toEqual(acknowledged);
  });

  it('keeps scoped YAML mutation sanitation in the repository adapter', async () => {
    const { optionsStore } = await setupStore();

    await optionsStore.save([
      {
        path: ['yamlConfig'],
        value: {
          contentTypes: {
            article: {
              fields: [
                { name: 'title', type: 'text', enabled: 'true' },
                { name: '', type: 'text', enabled: true }
              ]
            }
          }
        }
      }
    ]);

    expect(patchMock).toHaveBeenCalledWith([
      {
        path: ['yamlConfig'],
        value: {
          contentTypes: {
            article: {
              fields: [{ name: 'title', type: 'text', enabled: true }]
            }
          }
        }
      }
    ]);
  });

  it('uses strict replacement for imported or reset snapshots', async () => {
    const { replacePersisted } = await setupStore();
    const replacement = clone(DEFAULT_OPTIONS);
    replacement.interfaceTheme = 'dark';

    await replacePersisted(replacement);

    expect(replaceMock).toHaveBeenCalledWith(replacement);
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('suppresses stale acknowledgement publication and migration writeback after an observation', async () => {
    let repositoryListener: ((options: CompleteOptions) => void) | undefined;
    let resolveAcknowledgement: ((options: CompleteOptions) => void) | undefined;
    const delayedPatch = vi.fn(
      () =>
        new Promise<CompleteOptions>((resolve) => {
          resolveAcknowledgement = resolve;
        })
    );
    const { repositoryContainer } = await import('../../../src/shared/di/serviceRegistry');
    const { DI_TOKENS } = await import('../../../src/shared/di/tokens');
    repositoryContainer.reset();
    repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => ({
      get: getMock,
      patch: delayedPatch,
      replace: replaceMock,
      onChange: vi.fn((listener: (options: CompleteOptions) => void) => {
        repositoryListener = listener;
        return () => undefined;
      })
    }));
    const { optionsStore } = await import('../../../src/options/state/optionsStore');
    optionsStore.reset();
    const subscriber = vi.fn();
    optionsStore.subscribe(subscriber);
    optionsStore.replace(clone(DEFAULT_OPTIONS));
    subscriber.mockClear();

    const pending = optionsStore.save([{ path: ['interfaceTheme'], value: 'light' }]);
    const remote = clone(DEFAULT_OPTIONS);
    remote.interfaceTheme = 'dark';
    repositoryListener?.(remote);

    const oldAcknowledgement = clone(DEFAULT_OPTIONS);
    oldAcknowledgement.interfaceTheme = 'light';
    (oldAcknowledgement as Record<string, unknown>).yamlConfig = {
      contentTypes: { article: { fields: [{ name: '', type: 'text', enabled: true }] } }
    };
    resolveAcknowledgement?.(oldAcknowledgement);
    const returned = await pending;
    await Promise.resolve();

    expect(returned.interfaceTheme).toBe('light');
    expect(optionsStore.snapshot()?.interfaceTheme).toBe('dark');
    expect(subscriber).toHaveBeenCalledTimes(1);
    expect(subscriber).toHaveBeenLastCalledWith(
      expect.objectContaining({ interfaceTheme: 'dark' })
    );
    expect(delayedPatch).toHaveBeenCalledTimes(1);
  });

  it('keeps a later repository observation published while strict replace returns its acknowledgement', async () => {
    let repositoryListener: ((options: CompleteOptions) => void) | undefined;
    let resolveReplacement: ((options: CompleteOptions) => void) | undefined;
    const delayedReplace = vi.fn(
      () =>
        new Promise<CompleteOptions>((resolve) => {
          resolveReplacement = resolve;
        })
    );
    const { repositoryContainer } = await import('../../../src/shared/di/serviceRegistry');
    const { DI_TOKENS } = await import('../../../src/shared/di/tokens');
    repositoryContainer.reset();
    repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => ({
      get: getMock,
      patch: patchMock,
      replace: delayedReplace,
      onChange: vi.fn((listener: (options: CompleteOptions) => void) => {
        repositoryListener = listener;
        return () => undefined;
      })
    }));
    const { replacePersisted, optionsStore } =
      await import('../../../src/options/state/optionsStore');
    optionsStore.reset();
    const subscriber = vi.fn();
    optionsStore.subscribe(subscriber);
    optionsStore.replace(clone(DEFAULT_OPTIONS));
    subscriber.mockClear();

    const replacement = clone(DEFAULT_OPTIONS);
    replacement.interfaceTheme = 'light';
    const pending = replacePersisted(replacement);
    const remote = clone(DEFAULT_OPTIONS);
    remote.interfaceTheme = 'dark';
    repositoryListener?.(remote);
    resolveReplacement?.(replacement);
    const returned = await pending;

    expect(returned.interfaceTheme).toBe('light');
    expect(optionsStore.snapshot()?.interfaceTheme).toBe('dark');
    expect(subscriber).toHaveBeenCalledTimes(1);
    expect(subscriber).toHaveBeenLastCalledWith(
      expect.objectContaining({ interfaceTheme: 'dark' })
    );
  });

  it('does not re-emit identical snapshots to subscribers', async () => {
    const { optionsStore } = await setupStore();

    const listener = vi.fn();
    const unsubscribe = optionsStore.subscribe(listener);
    listener.mockClear();

    const snapshot = clone(DEFAULT_OPTIONS);
    optionsStore.replace(snapshot);
    optionsStore.replace(clone(snapshot));

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
