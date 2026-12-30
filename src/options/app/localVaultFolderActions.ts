import { sameVaultTarget } from '@shared/config/deviceLocalVaultTargets';
import { routerFromRest } from './productionStitchStorageLoad';
import type { LocalVaultDirectorySelection } from '@platform/interfaces/fileSystemAccess';
import {
  createOptionsPatch,
  OPTIONS_PATCH_PATHS,
  readOptionsPath
} from '../state/optionsPatchModel';
import { resolveCanonicalVaultId } from '@shared/config/vaultRouterIdentity';
import type { CompleteOptions } from '@shared/types/options';
import {
  OptionsMutationError,
  createOptionsMutationRequest,
  isOptionsMutationResponse
} from '@shared/types/optionsMutationMessages';
import type { VaultConfig, VaultRouterConfig } from '@shared/types/vault';
import type {
  ProductionStitchStorageControllerOptions,
  ProductionStitchStorageLoad
} from './productionStitchStorageTypes';

function uniqueVault(router: VaultRouterConfig, id: string) {
  const matches = router.vaults.filter((vault) => vault.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

function references(snapshot: CompleteOptions, id: string) {
  return (
    snapshot.rest.localFolderId === id ||
    snapshot.vaultRouter?.vaults.some((v) => v.localFolderId === id)
  );
}

export function createVaultFolderBinding(
  options: ProductionStitchStorageControllerOptions,
  load: ProductionStitchStorageLoad
) {
  let sequence = 0;
  async function releaseUnused(id: string) {
    // Only a new, unpublished selection belongs to this page. Replaced bindings
    // are exclusively owned by the background recovery journal.
    try {
      const stored = await options.readOptions?.();
      if (
        (stored && references(stored, id)) ||
        references(options.getDraft(), id) ||
        (await options.recoveryPending?.())
      )
        return;
      await options.fileSystemAccess?.removeDirectory(id);
    } catch (error) {
      console.warn('[Options] Could not verify or release unused folder', error);
    }
  }

  async function commit(
    original: VaultConfig,
    selection: LocalVaultDirectorySelection | undefined,
    isCurrent: () => boolean
  ) {
    let status: 'unsent' | 'in-flight' | 'rejected' | 'committed' = 'unsent';
    const id = original.id;
    const previous = original.localFolderId;
    const conflict = () => new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
    const publish = () => {
      if (!isCurrent()) return;
      const router = load.ensureVaultRouter();
      const current = uniqueVault(router, id);
      if (
        !current ||
        !sameVaultTarget(original, current) ||
        (current.localFolderId !== previous && current.localFolderId !== selection?.id)
      )
        return;
      current.localFolderId = selection?.id;
      current.localFolderName = selection?.name;
      if (current.id === resolveCanonicalVaultId(router)) load.syncDefaultRestFromVault(current);
      options.getState().activeLocalFolderVaultIndex = null;
      options.refreshAppData();
      options.render('storage');
    };
    try {
      if (!isCurrent()) throw conflict();
      if (options.flushDraft) await options.flushDraft();
      const stored = options.readOptions ? await options.readOptions() : options.getDraft();
      if (!isCurrent()) throw conflict();
      const liveRouter = load.ensureVaultRouter();
      const live = uniqueVault(liveRouter, id);
      const base = stored.vaultRouter;
      const router = structuredClone(base?.vaults.length ? base : routerFromRest(stored));
      const target = uniqueVault(router, id);
      if (
        !live ||
        !target ||
        !sameVaultTarget(original, live) ||
        !sameVaultTarget(original, target) ||
        (selection && target.enabled === false) ||
        live.localFolderId !== previous ||
        target.localFolderId !== previous
      )
        throw conflict();
      target.localFolderId = selection?.id;
      target.localFolderName = selection?.name;

      const requestId = `options-vault-${Date.now().toString(36)}-${++sequence}`;
      const expected = [createOptionsPatch(['vaultRouter'], base)];
      // A legacy first row is synthesized from REST. Protect those inputs too.
      if (!base?.vaults.length) {
        for (const path of OPTIONS_PATCH_PATHS) {
          if (path[0] === 'rest')
            expected.push(createOptionsPatch(path, readOptionsPath(stored, path)));
        }
      }
      const request = createOptionsMutationRequest(requestId, {
        kind: 'patch',
        expected,
        patches: [{ path: ['vaultRouter'], value: router }]
      });
      const repository = options.getMessagingRepository();
      status = 'in-flight';
      const response =
        await repository.send<Parameters<typeof isOptionsMutationResponse>[0]>(request);
      if (!isOptionsMutationResponse(response) || response.requestId !== requestId)
        throw new OptionsMutationError('INVALID_OPTIONS_MUTATION');
      if (!response.success) {
        status = 'rejected';
        throw new OptionsMutationError(response.errorCode);
      }
      if (!response.result.didWrite) throw new OptionsMutationError('INVALID_OPTIONS_MUTATION');
      status = 'committed';
      // A second window may already have superseded this commit while the reply
      // was in transit. Storage notifications can arrive after the reply.
      if (options.readOptions) {
        const latest = await options.readOptions();
        const row = latest.vaultRouter && uniqueVault(latest.vaultRouter, id);
        if (!row || row.localFolderId !== selection?.id) throw conflict();
      }
    } catch (error) {
      if ((status === 'in-flight' || status === 'rejected') && options.readOptions) {
        // A lost reply can follow a durable commit. A preimage during recovery
        // cannot prove that an unacknowledged write will never commit.
        const stored = await options.readOptions();
        const actual = stored.vaultRouter && uniqueVault(stored.vaultRouter, id);
        if (actual && actual.localFolderId === selection?.id) {
          publish();
          return;
        }
      }
      if (selection && (status === 'unsent' || status === 'rejected'))
        await releaseUnused(selection.id);
      throw error;
    }
    publish();
  }
  return { commit };
}
