import { getTestRestUrls } from '../../fixtures/configTestHelpers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProductionStitchStorageController } from '@options/app/productionStitchStorageController';
import { createMemoryStorageService } from '@platform/preview/memoryStorage';
import { chromeFileSystemAccessService } from '@platform/chrome/fileSystemAccess';
import { installLocalVaultIndexedDbHarness } from '../../../src/dev/localVaultIndexedDbHarness';
import { OptionsMutationCoordinator } from '../../../src/background/services/optionsMutationCoordinator';
import { createDeviceLocalPrivacyCommitter } from '../../../src/background/services/deviceLocalPrivacyCommitter';
import { ChromeOptionsRepository } from '../../../src/infrastructure/repositories/ChromeOptionsRepository';
import { handleOptionsMutationMessage } from '../../../src/background/listeners/optionsMutationMessages';
import {
  createOptionsMutationFailureResponse,
  type OptionsMutationRequest
} from '@shared/types/optionsMutationMessages';
import { asType, partialOf } from '../../utils/typeHelpers';
import type { PreviewStoreState } from '@options/stitch/types';
import type { IMessagingRepository } from '@shared/repositories';

const original = {
  id: 'one',
  name: 'One',
  vault: 'One',
  httpsUrl: '',
  httpUrl: '',
  apiKey: '',
  enabled: true,
  isDefault: true
};
const other = { ...original, id: 'two', name: 'Two', vault: 'Two', isDefault: false };
const selection = { id: 'selected', name: 'Selected' };
type Mode =
  | 'lagged'
  | 'ok'
  | 'reject'
  | 'lost'
  | 'pending'
  | 'conflict'
  | 'superseded'
  | 'recovery';
async function setup(mode: Mode = 'ok', native = false) {
  const storage = createMemoryStorageService();
  const repository = new ChromeOptionsRepository(storage);
  const coordinator = new OptionsMutationCoordinator(repository, {
    deviceLocalPrivacyCommitter: createDeviceLocalPrivacyCommitter(storage, repository)
  });
  await coordinator.patch([
    {
      path: ['vaultRouter'],
      value: { defaultVaultId: 'one', vaults: [original, other], rules: [] }
    }
  ]);
  let draft = await repository.get();
  let active = true;
  const state = partialOf<PreviewStoreState>({});
  let release: (s: typeof selection) => void = () => {
    throw new Error('Picker not open');
  };
  const picker = new Promise<typeof selection>((resolve) => {
    release = resolve;
  });
  const remove = vi.fn(() => Promise.resolve());
  const notice = vi.fn();
  const requests: OptionsMutationRequest[] = [];
  const send = async (message: OptionsMutationRequest) => {
    if (message.type !== 'ZENDIO_OPTIONS_MUTATION') return;
    requests.push(message);
    if (mode === 'reject' || mode === 'recovery')
      return createOptionsMutationFailureResponse(message.requestId, 'OPTIONS_STORAGE_FAILURE');
    if (mode === 'pending') throw new Error('Disconnected before acknowledgement');
    if (mode === 'conflict')
      await coordinator.patch([
        { path: ['vaultRouter'], value: { defaultVaultId: 'two', vaults: [other], rules: [] } }
      ]);
    const response = await handleOptionsMutationMessage(coordinator, message);
    if (mode === 'superseded' || mode === 'lagged') {
      await coordinator.patch([
        {
          path: ['vaultRouter'],
          value: { defaultVaultId: 'one', vaults: [original, other], rules: [] }
        }
      ]);
      if (mode !== 'lagged') draft = await repository.get();
    }
    if (mode === 'lost') throw new Error('Lost reply after durable commit');
    return response;
  };
  const controller = createProductionStitchStorageController({
    fileSystemAccess: native
      ? chromeFileSystemAccessService
      : {
          ...chromeFileSystemAccessService,
          chooseDirectory: () => picker,
          removeDirectory: remove
        },
    getDraft: () => draft,
    readOptions: () => repository.get(),
    recoveryPending: () => Promise.resolve(mode === 'recovery'),
    getState: () => state,
    getMessagingRepository: () => asType<IMessagingRepository>({ send }),
    getConnectionNotice: () => undefined,
    setConnectionNotice: notice,
    isActive: () => active,
    render: vi.fn(),
    refreshAppData: vi.fn(),
    scheduleDraftSave: vi.fn()
  });
  return {
    controller,
    repository,
    remove,
    notice,
    requests,
    release: () => release(selection),
    dispose: () => {
      active = false;
    },
    draft: () => draft,
    async rebase(vaults: NonNullable<typeof draft.vaultRouter>['vaults']) {
      await coordinator.patch([
        {
          path: ['vaultRouter'],
          value: {
            defaultVaultId: vaults.some((v) => v.id === 'one') ? 'one' : 'two',
            vaults,
            rules: []
          }
        }
      ]);
      draft = await repository.get();
    }
  };
}

afterEach(() => vi.unstubAllGlobals());
describe('folder selection and authoritative changes', () => {
  it('uses stable identity after reorder and leaves other changes intact', async () => {
    const f = await setup();
    const pending = f.controller.chooseVaultLocalFolder(0);
    await f.rebase([other, original]);
    f.release();
    await pending;
    expect((await f.repository.get()).vaultRouter?.vaults).toMatchObject([
      { id: 'two' },
      { id: 'one', name: 'One', localFolderId: selection.id }
    ]);
    expect(f.draft().rest.localFolderId).toBe(selection.id);
  });
  it.each([
    { name: 'Renamed', vault: 'Renamed' },
    { httpUrl: getTestRestUrls('changed.test').httpUrl },
    { apiKey: 'rotated' },
    { enabled: false }
  ])(
    'requires a new selection when a stable ID changes target during the picker %j',
    async (change) => {
      const f = await setup();
      const pending = f.controller.chooseVaultLocalFolder(0);
      await f.rebase([other, { ...original, ...change }]);
      f.release();
      await pending;
      expect(f.requests).toHaveLength(0);
      expect(f.remove).toHaveBeenCalledWith(selection.id);
      expect((await f.repository.get()).vaultRouter?.vaults[1]).toMatchObject({
        id: 'one',
        ...change
      });
      expect(f.draft().vaultRouter?.vaults[1]?.localFolderId).toBeUndefined();
      expect(f.draft().rest.localFolderId).toBeUndefined();
      expect(f.notice).toHaveBeenCalled();
    }
  );
  it.each(['deleted', 'rebound', 'shared'] as const)(
    'abandons an obsolete selection when %s',
    async (mode) => {
      const f = await setup();
      const pending = f.controller.chooseVaultLocalFolder(0);
      await f.rebase(
        mode === 'deleted'
          ? [other]
          : [
              { ...original, localFolderId: 'newer', localFolderName: 'Newer' },
              mode === 'shared'
                ? { ...other, localFolderId: selection.id, localFolderName: selection.name }
                : other
            ]
      );
      f.release();
      await pending;
      expect(f.requests).toHaveLength(0);
      expect(f.remove).toHaveBeenCalledTimes(mode === 'shared' ? 0 : 1);
    }
  );
  it('rejects drift between the last read and the queued commit', async () => {
    const f = await setup('conflict');
    f.release();
    await f.controller.chooseVaultLocalFolder(0);
    expect(f.requests).toHaveLength(1);
    expect((await f.repository.get()).vaultRouter?.vaults.map((v) => v.id)).toEqual(['two']);
    expect(f.remove).toHaveBeenCalledTimes(1);
  });
  it('does not resurrect a selection cleared by a later writer before acknowledgement', async () => {
    const f = await setup('superseded');
    f.release();
    await f.controller.chooseVaultLocalFolder(0);
    expect(f.requests).toHaveLength(1);
    expect(f.draft().rest.localFolderId).toBeUndefined();
    expect(f.draft().vaultRouter?.vaults[0]?.localFolderId).toBeUndefined();
    expect(f.remove).not.toHaveBeenCalled();
  });
  it('leaves a rejected selection to the recovery journal when an operation is pending', async () => {
    const f = await setup('recovery');
    f.release();
    await f.controller.chooseVaultLocalFolder(0);
    expect(f.notice).toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });
  it('recovers a lost acknowledgement by reading back the durable binding', async () => {
    const f = await setup('lost');
    f.release();
    await f.controller.chooseVaultLocalFolder(0);
    expect(f.draft().rest.localFolderId).toBe(selection.id);
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.notice).not.toHaveBeenCalled();
  });
  it('does not delete or publish a possibly in-flight binding', async () => {
    const f = await setup('pending');
    f.release();
    await f.controller.chooseVaultLocalFolder(0);
    expect(f.draft().rest.localFolderId).toBeUndefined();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.notice).toHaveBeenCalled();
  });
  it.each(['dispose', 'reject', 'ok'] as const)(
    'checks actual handle lifetime for %s',
    async (mode) => {
      const f = await setup(mode === 'reject' ? 'reject' : 'ok', true);
      const db = installLocalVaultIndexedDbHarness();
      try {
        vi.stubGlobal('showDirectoryPicker', () =>
          Promise.resolve({ name: 'Audit', queryPermission: () => Promise.resolve('granted') })
        );
        const pending = f.controller.chooseVaultLocalFolder(0);
        if (mode === 'dispose') f.dispose();
        await pending;
        const records = db.snapshot().records;
        expect(records).toHaveLength(mode === 'ok' ? 1 : 0);
        const id = (await f.repository.get()).vaultRouter?.vaults[0]?.localFolderId;
        expect(id).toBe(records[0]?.id);
        expect(f.draft().rest.localFolderId).toBe(id);
        expect(f.draft().vaultRouter?.vaults[0]?.localFolderId).toBe(id);
      } finally {
        db.dispose();
      }
    }
  );
});

it('second writer before acknowledgement but delayed local change event', async () => {
  const f = await setup('lagged');
  f.release();
  await f.controller.chooseVaultLocalFolder(0);
  const durable = (await f.repository.get()).vaultRouter?.vaults[0]?.localFolderId;
  const shown = f.draft().vaultRouter?.vaults[0]?.localFolderId;
  expect(durable).toBeUndefined();
  expect(shown).toEqual(durable);
  expect(f.notice).toHaveBeenCalled();
});
