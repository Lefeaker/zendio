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
import { mergeOptions } from '../../src/shared/config/optionsMerger';
import { DEFAULT_OPTIONS } from '../../src/shared/config/defaultOptions';
import { handleOptionsMutationMessage } from '../../src/background/listeners/optionsMutationMessages';
import {
  OptionsMutationError,
  createOptionsMutationSuccessResponse
} from '../../src/shared/types/optionsMutationMessages';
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
import { createOptionsController } from '../../src/options/app/optionsController';
import { createChromeOptionsPersistence } from '../../src/options/services/persistence';
import { createOptionsFormAdapter } from '../../src/options/components/optionsFormAdapter';
import type { IOptionsRepository } from '../../src/shared/repositories';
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
  let optionsRepository: IOptionsRepository;
  let coordinator: ReturnType<typeof createOptionsMutationCoordinator>;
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
    coordinator = createOptionsMutationCoordinator(rawOptionsRepository, {
      createOperationId: () => 'yaml-overrides-e2e',
      yieldAfterWrite: () => Promise.resolve()
    });
    optionsRepository = createBackgroundOptionsRepository(rawOptionsRepository, coordinator);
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

  function registerOptionsClient() {
    resetYamlConfigOverridesStore();
    repositoryContainer.reset();
    const reader = new ChromeOptionsRepository(harness.storage);
    const client = new OptionsMutationClient(reader, harness.messaging);
    repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, () => client);
    return client;
  }

  it.each(['before', 'after'])(
    'keeps acknowledged YAML when the storage event arrives %s the initial notification',
    async (order) => {
      const client = registerOptionsClient();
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

  it.each(['unchanged', 'initial', 'reload'])(
    'keeps the current theme and exported YAML after a delayed %s read',
    async (phase) => {
      registerOptionsClient();
      const config = (interfaceTheme: 'light' | 'dark', name: string) =>
        ({
          interfaceTheme,
          yamlConfig: {
            contentTypes: {
              article: {
                customFields: [
                  { name, type: 'text', enabled: true, isCustom: true, defaultValue: 'confirmed' }
                ]
              }
            }
          }
        }) satisfies StoredOptions;
      const original = config('light', 'old_field');
      const external = config('dark', 'new_field');
      await syncArea.set('options', original);
      const controller = createOptionsController({
        persistence: createChromeOptionsPersistence(),
        formAdapter: createOptionsFormAdapter()
      });
      let release = () => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        await vi.waitFor(() => expect(controller.getSnapshot()?.interfaceTheme).toBe('light'));
        if (phase === 'reload') await controller.loadInitialState();

        const get = syncArea.get.bind(syncArea);
        const read = vi.spyOn(syncArea, 'get').mockImplementationOnce(async (key) => {
          const captured = await get(key);
          await hold;
          return captured;
        });
        const pending = phase === 'reload' ? controller.loadRaw() : controller.loadInitialState();
        await vi.waitFor(() => expect(read).toHaveBeenCalledWith('options'));
        const expected = phase === 'unchanged' ? original : external;
        if (expected === external) {
          await syncArea.set('options', external);
          await vi.waitFor(() => expect(controller.getSnapshot()).toMatchObject(external));
          expect(getYamlConfigOverrides()).toMatchObject(external.yamlConfig);
        }
        release();
        const returned = await pending;
        expect(await syncArea.get('options')).toEqual(expected);
        expect(returned).toMatchObject(expected);
        expect(controller.getSnapshot()).toMatchObject(expected);
        expect(optionsStore.snapshot()).toMatchObject(expected);
        expect(getYamlConfigOverrides()).toMatchObject(expected.yamlConfig);
        const frontMatter = generateYamlFrontMatter('article', {
          type: 'article',
          title: 'Example',
          tags: ['example'],
          url: 'https://example.com/',
          clipped_at: '2024-11-11T10:00:00Z'
        });
        expect(frontMatter).toContain(
          expected === external ? 'new_field: "confirmed"' : 'old_field: "confirmed"'
        );
        expect(frontMatter).not.toContain(expected === external ? 'old_field:' : 'new_field:');
        expect(await controller.loadRaw()).toMatchObject(expected);
      } finally {
        release();
        await controller.dispose();
      }
    }
  );

  it.each(['current', 'previous'])(
    'checks a %s normalization against persisted YAML before the store observes changes',
    async (name) => {
      const config = (
        field: string,
        normalized = false
      ): NonNullable<StoredOptions['yamlConfig']> => ({
        contentTypes: {
          article: {
            customFields: [
              {
                name: field,
                type: 'text',
                enabled: true,
                ...(normalized ? { isCustom: true } : {})
              }
            ]
          }
        }
      });
      const current: StoredOptions = {
        interfaceTheme: 'dark',
        yamlConfig: config('current', true)
      };
      const persisted: StoredOptions = { interfaceTheme: 'dark', yamlConfig: config('current') };
      await syncArea.set('options', persisted);
      // Only the non-canonical read is simulated. The coordinator checks the actual storage.
      vi.spyOn(optionsRepository, 'get').mockResolvedValueOnce({
        ...DEFAULT_OPTIONS,
        interfaceTheme: 'light',
        yamlConfig: config(name)
      });
      if (name === 'previous') {
        await expect(optionsStore.load()).rejects.toThrow('EXTERNAL_SYNC_CONFLICT');
        expect(await syncArea.get('options')).toEqual(persisted);
      } else {
        await expect(optionsStore.load()).resolves.toMatchObject(current);
        expect(await syncArea.get('options')).toEqual(current);
      }
      expect(await optionsStore.load()).toMatchObject(current);
      expect(getYamlConfigOverrides()).toEqual(current.yamlConfig);
    }
  );

  function delayStorageInvalidations() {
    // optionsStore.reset() can already have installed the shared repository watcher.
    resetYamlConfigOverridesStore();
    const delayed: Array<() => void> = [];
    const watch = syncArea.watchKey.bind(syncArea);
    vi.spyOn(syncArea, 'watchKey').mockImplementation((key, callback) =>
      watch(key, (value, change) => delayed.push(() => callback(value, change)))
    );
    return delayed;
  }

  it.each(['notification', 'acknowledgement', 'failure'])(
    'persists the final YAML on pagehide with the prior patch in the %s case',
    async (first) => {
      const delayed = first === 'acknowledgement' ? delayStorageInvalidations() : [];
      const onSaveError = vi.fn();
      const controller = createOptionsController({
        onSaveError,
        persistence: createChromeOptionsPersistence(),
        formAdapter: createOptionsFormAdapter()
      });
      let release = () => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const patch = optionsRepository.patch.bind(optionsRepository);
      const config = (name: string): NonNullable<StoredOptions['yamlConfig']> => ({
        contentTypes: {
          article: {
            customFields: [{ name, type: 'text', enabled: true, isCustom: true }]
          }
        }
      });
      const original = await controller.loadInitialState();
      const previous = config('previous');
      const latest = config('latest');
      const writes = vi
        .spyOn(optionsRepository, 'patch')
        .mockImplementationOnce(async (...args) => {
          if (first === 'failure') {
            await hold;
            throw new Error('first write rejected');
          }
          const result = await patch(...args);
          if (first === 'notification') await hold;
          return result;
        });
      controller.scheduleAutoSave(() => ({ ...original, yamlConfig: previous }));
      const flush = controller.flushPendingAutoSave();
      try {
        if (first === 'notification') {
          await vi.waitFor(() =>
            expect(controller.getSnapshot()?.yamlConfig).toMatchObject(previous)
          );
        } else if (first === 'acknowledgement') {
          await flush;
          expect(delayed.length).toBeGreaterThan(0);
          expect(controller.getSnapshot()?.yamlConfig).toMatchObject(previous);
        }
        controller.scheduleAutoSave(() => ({ ...original, yamlConfig: latest }));
        const exit = controller.flushPendingAutoSave('pagehide');
        expect(writes).toHaveBeenCalledTimes(2);
        await exit;
        delayed.forEach((notify) => notify());
        const persisted = await syncArea.get<StoredOptions>('options');
        expect(persisted?.yamlConfig).toMatchObject(latest);
        expect((await optionsRepository.get()).yamlConfig).toMatchObject(latest);
      } finally {
        release();
        await flush;
        await controller.dispose();
      }
      expect(onSaveError).toHaveBeenCalledTimes(first === 'failure' ? 1 : 0);
      expect((await optionsRepository.get()).yamlConfig).toMatchObject(latest);
      expect(getYamlConfigOverrides()).toMatchObject(latest);
    }
  );

  // Generate independent worker-loss orders; vary the other failure boundaries
  // only where they change how a receipt or the current authority can be read.
  const patchOrders = [
    ...['in flight', 'checking', 'after'].flatMap((edit) =>
      ['idle', 'off', 'off then on'].flatMap((remote) =>
        [false, true].map((exit) => ({ failure: 'restart', edit, remote, exit }))
      )
    ),
    ...['undelivered', 'lookup failed', 'read failed', 'evicted', 'confirmed'].map((failure) => ({
      failure,
      edit: 'after',
      remote: 'idle',
      exit: false
    })),
    ...['early notice', 'late notice', 'reviewed retry', 'repeat'].map((edit) => ({
      failure: 'restart',
      edit,
      remote: 'idle',
      exit: false
    }))
  ];
  it.each(patchOrders)(
    'persists a reversal with YAML: $failure, $edit, remote $remote, exit=$exit',
    async ({ failure, edit, remote, exit }) => {
      const delayed = delayStorageInvalidations();
      const client = registerOptionsClient();
      const owner = { id: 'extension', documentId: 'options', tabId: 7, frameId: 0 };
      const sent: Array<{ id: string; patches: object[] }> = [];
      const receipts: string[] = [];
      const onSaveError = vi.fn();
      const onSaveSuccess = vi.fn();
      const onAutoSaveRecovered = vi.fn();
      const controller = createOptionsController({
        persistence: createChromeOptionsPersistence(),
        formAdapter: createOptionsFormAdapter(),
        onSaveError,
        onSaveSuccess,
        onAutoSaveRecovered
      });
      const initial = mergeOptions(await controller.loadInitialState());
      expect(initial.fragmentClipper.captureContext).toBe(false);
      const enabled = structuredClone(initial);
      enabled.fragmentClipper.captureContext = true;
      const reverse = () => controller.scheduleAutoSave(() => initial);
      const capture = (value: boolean) => ({ path: ['fragmentClipper', 'captureContext'], value });
      const deliver = () => delayed.splice(0).forEach((notify) => notify());
      const observeEnabled = async () => {
        deliver();
        await vi.waitFor(() =>
          expect(controller.getSnapshot()?.fragmentClipper?.captureContext).toBe(true)
        );
      };
      const remoteValues: boolean[] = [];
      const committed: boolean[] = [];
      let firstStored = false;
      harness.messaging.setHandler(async (message) => {
        if (
          !message ||
          typeof message !== 'object' ||
          !('command' in message) ||
          !('requestId' in message) ||
          !message.command ||
          typeof message.command !== 'object' ||
          !('kind' in message.command)
        )
          throw new Error('Expected mutation');
        const command = message.command;
        if (command.kind === 'patchReceipt') {
          receipts.push(String(message.requestId));
          if (edit === 'checking') reverse();
          if (failure === 'lookup failed') throw new Error('Channel closed');
          if (failure === 'restart')
            coordinator = createOptionsMutationCoordinator(
              new ChromeOptionsRepository(harness.storage)
            );
          if (failure === 'evicted') {
            for (let i = 0; i < 128; i++)
              await handleOptionsMutationMessage(
                coordinator,
                {
                  ...message,
                  requestId: 'unrelated-' + i,
                  command: { kind: 'patch', patches: [capture(true)] }
                },
                owner
              );
          }
          const reply = await handleOptionsMutationMessage(coordinator, message, owner);
          committed.push(
            !!reply && typeof reply === 'object' && 'committed' in reply && reply.committed === true
          );
          if (failure === 'read failed')
            vi.spyOn(client, 'get').mockRejectedValueOnce(new Error('Read unavailable'));
          return reply;
        }
        if (
          !('patches' in command) ||
          !Array.isArray(command.patches) ||
          !command.patches.every(
            (patch): patch is object => patch !== null && typeof patch === 'object'
          )
        )
          throw new Error('Expected patch');
        sent.push({ id: String(message.requestId), patches: command.patches });
        if (sent.length !== 1) return handleOptionsMutationMessage(coordinator, message, owner);
        if (failure === 'undelivered') return undefined;
        const reply = await handleOptionsMutationMessage(coordinator, message, owner);
        firstStored =
          !!reply && typeof reply === 'object' && 'success' in reply && reply.success === true;
        if (edit === 'early notice') await observeEnabled();
        for (const checked of remote === 'idle' ? [] : remote === 'off' ? [false] : [false, true]) {
          const stored = await optionsRepository.patch({
            path: ['fragmentClipper', 'captureContext'],
            value: checked
          });
          remoteValues.push(stored.fragmentClipper.captureContext);
        }
        if (edit === 'in flight') reverse();
        return undefined;
      });
      try {
        controller.scheduleAutoSave(() => enabled);
        const result = await controller.flushPendingAutoSave().catch((error: Error) => error);
        expect(firstStored).toBe(failure !== 'undelivered');
        expect(sent.map(({ patches }) => patches)).toEqual([[capture(true)]]);
        expect(receipts).toEqual([sent[0]?.id]);
        expect(committed).toEqual(
          failure === 'lookup failed' ? [] : [failure === 'read failed' || failure === 'confirmed']
        );
        expect(remoteValues).toEqual(
          remote === 'idle' ? [] : remote === 'off' ? [false] : [false, true]
        );
        if (failure !== 'confirmed' && edit !== 'early notice') {
          expect(result).toBeInstanceOf(OptionsMutationError);
          expect(onSaveError).toHaveBeenCalledWith('auto', result, {
            intentId: 1,
            admissionGeneration: 1
          });
        } else {
          expect(result).toBeUndefined();
          expect(onSaveError).not.toHaveBeenCalled();
        }
        if (edit === 'late notice') await observeEnabled();
        if (edit === 'reviewed retry') await controller.flushPendingAutoSave('reviewed');
        if (edit !== 'in flight' && edit !== 'checking') reverse();
        if (edit === 'repeat') {
          controller.scheduleAutoSave(() => enabled);
          reverse();
        }
        const latest = structuredClone(initial);
        latest.yamlConfig = {
          contentTypes: {
            article: {
              customFields: [{ name: 'new_field', type: 'text', enabled: true, isCustom: true }]
            }
          }
        };
        controller.scheduleAutoSave(() => latest);
        const retry = edit === 'reviewed retry';
        const generation = 3 + (retry ? 1 : 0) + (edit === 'repeat' ? 2 : 0);
        const settledBeforeSave = retry || edit === 'late notice';
        expect(onAutoSaveRecovered).toHaveBeenCalledTimes(settledBeforeSave ? 1 : 0);
        const flush = controller.flushPendingAutoSave(exit ? 'pagehide' : undefined);
        const dispatched = sent.map(({ patches }) => patches);
        await flush;
        expect(dispatched).toEqual([
          [capture(true)],
          ...(retry ? [[capture(true)]] : []),
          [capture(false), { path: ['yamlConfig'], value: latest.yamlConfig }]
        ]);
        expect(new Set(sent.map(({ id }) => id)).size).toBe(sent.length);
        if (!settledBeforeSave && failure !== 'confirmed' && edit !== 'early notice')
          expect(onAutoSaveRecovered).toHaveBeenCalledWith(
            expect.objectContaining({ admissionGeneration: generation })
          );
        expect(onSaveSuccess.mock.calls.at(-1)?.[2]).toMatchObject({
          admissionGeneration: generation
        });
        deliver();
        const expected = {
          fragmentClipper: { captureContext: false },
          yamlConfig: latest.yamlConfig
        };
        expect(await syncArea.get('options')).toMatchObject(expected);
        expect(await optionsRepository.get()).toMatchObject(expected);
        expect(controller.getSnapshot()).toMatchObject(expected);
        expect(getYamlConfigOverrides()).toMatchObject(latest.yamlConfig);
      } finally {
        deliver();
        await controller.dispose();
      }
    }
  );

  it.each(['confirmed', 'unknown', 'rejected'])(
    'preserves queued YAML after a prior patch with outcome %s',
    async (outcome) => {
      const previous = optionsRepository;
      const delayed = delayStorageInvalidations();
      registerOptionsClient();
      const owner = { id: 'extension', tabId: 2, frameId: 0, documentId: 'options' };
      const sent: string[][] = [];
      let committed = () => {};
      const stored = new Promise<void>((resolve) => {
        committed = resolve;
      });
      let release = () => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      harness.messaging.setHandler(async (message) => {
        const result = await handleOptionsMutationMessage(coordinator, message, owner);
        if (
          !message ||
          typeof message !== 'object' ||
          !('command' in message) ||
          !message.command ||
          typeof message.command !== 'object' ||
          !('patches' in message.command) ||
          !Array.isArray(message.command.patches)
        )
          return result;
        sent.push(message.command.patches.map((p: { path: string[] }) => p.path.join('.')));
        if (sent.length !== 1) return result;
        committed();
        await hold;
        return outcome === 'rejected' ? result : undefined;
      });
      const controller = createOptionsController({
        persistence: createChromeOptionsPersistence(),
        formAdapter: createOptionsFormAdapter()
      });
      const initial = await controller.loadInitialState();
      if (outcome === 'rejected')
        vi.spyOn(coordinator, 'execute').mockRejectedValueOnce(
          new OptionsMutationError('OPTIONS_STORAGE_FAILURE')
        );
      const local: StoredOptions = { ...initial, interfaceTheme: 'dark' };
      const latest: NonNullable<StoredOptions['yamlConfig']> = {
        contentTypes: {
          article: {
            customFields: [{ name: 'latest', type: 'text', enabled: true, isCustom: true }]
          }
        }
      };
      controller.scheduleAutoSave(() => local);
      const flush = controller.flushPendingAutoSave();
      try {
        await stored;
        if (outcome !== 'rejected')
          await previous.patch({ path: ['interfaceTheme'], value: 'light' });
        if (outcome === 'unknown')
          coordinator = createOptionsMutationCoordinator(
            new ChromeOptionsRepository(harness.storage)
          );
        controller.scheduleAutoSave(() => ({ ...local, yamlConfig: latest }));
        const next = controller.flushPendingAutoSave();
        release();
        await Promise.all([flush, next]);
        expect(delayed.length).toBeGreaterThan(0);
        delayed.forEach((notify) => notify());
        expect(sent).toEqual([
          ['interfaceTheme'],
          outcome === 'rejected' ? ['interfaceTheme', 'yamlConfig'] : ['yamlConfig']
        ]);
        expect(await previous.get()).toMatchObject({
          interfaceTheme: outcome === 'rejected' ? 'dark' : 'light',
          yamlConfig: latest
        });
      } finally {
        release();
        await controller.dispose();
      }
    }
  );

  it.each([true, false])(
    'preserves a later YAML edit after a missing replacement reply with document identity=%s',
    async (identified) => {
      const delayed = delayStorageInvalidations();
      registerOptionsClient();
      const owner = identified
        ? { documentId: 'options', id: 'extension', tabId: 1 }
        : { id: 'extension', tabId: 1 };
      const commands: string[] = [];
      harness.messaging.setHandler(async (message) => {
        const result = await handleOptionsMutationMessage(coordinator, message, owner);
        if (
          !message ||
          typeof message !== 'object' ||
          !('command' in message) ||
          !message.command ||
          typeof message.command !== 'object' ||
          !('kind' in message.command)
        )
          throw new Error('Expected options command');
        commands.push(String(message.command.kind));
        return message.command.kind === 'replace' ? undefined : result;
      });
      const controller = createOptionsController({
        persistence: createChromeOptionsPersistence(),
        formAdapter: createOptionsFormAdapter()
      });
      const initial = mergeOptions(await controller.loadInitialState());
      const before = structuredClone(initial);
      before.aiChat.userName = 'stale';
      const latest = structuredClone(before);
      latest.yamlConfig = {
        contentTypes: {
          article: {
            customFields: [{ name: 'latest', type: 'text', enabled: true, isCustom: true }]
          }
        }
      };
      const imported = mergeOptions({ aiChat: { userName: 'imported' } });
      try {
        controller.scheduleAutoSave(() => before);
        const result = controller.applyImportedConfig(imported);
        controller.scheduleAutoSave(() => latest);
        if (identified) await result;
        else await expect(result).rejects.toMatchObject({ code: 'INVALID_OPTIONS_MUTATION' });
        await controller.flushPendingAutoSave();
        expect(await optionsRepository.get()).toMatchObject({
          aiChat: { userName: 'imported' },
          yamlConfig: latest.yamlConfig
        });
        expect(commands).toEqual(['replace', 'replaceReceipt', 'patch']);
        expect(delayed.length).toBeGreaterThan(0);
        delayed.forEach((notify) => notify());
        expect(getYamlConfigOverrides()).toMatchObject(latest.yamlConfig);
      } finally {
        await controller.dispose();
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
