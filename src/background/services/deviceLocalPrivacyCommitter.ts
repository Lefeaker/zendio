import { resolveRoutingChoice } from './resolveRoutingChoice';
import { restoreRoutingBackup, migrateRoutingPages } from './restoreRoutingBackup';
import { restoreMirror, ROUTING_CONFLICT_KEY } from '../../shared/config/publishRoutingRecovery';
import { fitsPortableOptions } from '../../shared/config/routingStorage';
import type { StorageService } from '../../platform/interfaces/storage';
import {
  optionsValuesEqual,
  optionsVerificationMatches,
  type DeviceLocalPrivacyCommitter,
  type OptionsMutationVerification,
  type OptionsRawStorageRepository
} from '../../infrastructure/repositories/ChromeOptionsRepository';
import {
  containsDeviceLocalPrivacy,
  DeviceLocalPrivacyStore,
  omitDeviceLocalPrivacy
} from '../../shared/config/deviceLocalPrivacy';
import { normalizeRaw as rawObject } from '../../shared/config/deviceLocalVaultBindings';
import type { PlainStructuredObject } from '../../shared/config/losslessObjectBoundaryTypes';
import { decodeStoredOptions } from '../../shared/config/storedOptionsCodec';
import {
  portableOptionsIdentity,
  replayRoutingPreimage,
  type DeviceLocalVaultRecoveryObservation,
  type DeviceLocalVaultRecoveryTransactionV3
} from '../../shared/config/deviceLocalVaultRecoveryTransaction';
import {
  OptionsMutationError,
  type OptionsMutationCommand
} from '../../shared/types/optionsMutationMessages';

const mutatesPrivacy = (command: OptionsMutationCommand) =>
  command.kind === 'patch'
    ? command.patches.some((patch) => patch.path[0] === 'privacyPreferences')
    : command.kind === 'replace' &&
      Object.prototype.hasOwnProperty.call(command.replacement, 'privacyPreferences');
function portableVerification(
  verification: OptionsMutationVerification,
  next: PlainStructuredObject
): OptionsMutationVerification {
  return verification.kind === 'full'
    ? { kind: 'full', expected: next }
    : {
        kind: 'paths',
        expected: [
          ...verification.expected.filter(({ path }) => path[0] !== 'privacyPreferences'),
          { path: ['privacyPreferences'], value: undefined }
        ]
      };
}
const recoveryRequest = (transaction: DeviceLocalVaultRecoveryTransactionV3) => ({
  portablePreimage: transaction.portable.preimage,
  preimageIdentity: transaction.portable.preimageIdentity,
  proposedIdentity: transaction.portable.proposedIdentity,
  privacyRestoreTarget: transaction.privacy.restoreTarget,
  privacyForwardTarget: transaction.privacy.forwardTarget
});
type RecoveryRequest = ReturnType<typeof recoveryRequest>;

export function createDeviceLocalPrivacyCommitter(
  storage: StorageService,
  repository: OptionsRawStorageRepository
): DeviceLocalPrivacyCommitter {
  const local = new DeviceLocalPrivacyStore(storage.local);
  const yieldWrite = () => new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
  const rollback = async () => {
    try {
      await local.rollback();
    } catch {
      throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
    }
  };
  const observe = async (
    transaction: DeviceLocalVaultRecoveryTransactionV3,
    direction: 'forward' | 'restore'
  ): Promise<DeviceLocalVaultRecoveryObservation> => {
    try {
      const request = recoveryRequest(transaction);
      const portableRaw = rawObject(await repository.readRaw());
      const identity = await portableOptionsIdentity(portableRaw);
      const primaryIdentity =
        direction === 'forward' ? request.proposedIdentity : request.preimageIdentity;
      const secondaryIdentity =
        direction === 'forward' ? request.preimageIdentity : request.proposedIdentity;
      const portableState =
        identity === primaryIdentity
          ? direction === 'forward'
            ? 'proposal'
            : 'preimage'
          : identity === secondaryIdentity
            ? direction === 'forward'
              ? 'preimage'
              : 'proposal'
            : 'third';
      const privacy = (await local.read(portableRaw)).preferences;
      const primary =
        direction === 'forward' ? request.privacyForwardTarget : request.privacyRestoreTarget;
      const secondary =
        direction === 'forward' ? request.privacyRestoreTarget : request.privacyForwardTarget;
      const privacyState = optionsValuesEqual(privacy, primary)
        ? direction
        : optionsValuesEqual(privacy, secondary)
          ? direction === 'forward'
            ? 'restore'
            : 'forward'
          : 'third';
      return { portableState, privacyState, portableRaw, privacy };
    } catch (error) {
      if (error instanceof OptionsMutationError) throw error;
      throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
    }
  };
  const restorePortable = async (transaction: DeviceLocalVaultRecoveryTransactionV3) => {
    const request = recoveryRequest(transaction);
    await replayRoutingPreimage(storage, transaction);
    await yieldWrite();
    const raw = rawObject(await repository.readRaw());
    if ((await portableOptionsIdentity(raw)) !== request.preimageIdentity)
      throw new Error('PORTABLE_RESTORE_UNVERIFIED');
  };
  const restorePrivacy = async (request: RecoveryRequest) => {
    await local.begin();
    await local.commit(request.privacyRestoreTarget);
    const restored = (await local.read(await repository.readRaw())).preferences;
    if (!optionsValuesEqual(restored, request.privacyRestoreTarget))
      throw new Error('PRIVACY_RESTORE_UNVERIFIED');
  };
  return {
    recover: rollback,
    resolveRouting: (choice, quota) => resolveRoutingChoice(storage, choice, quota),
    observe,
    async compensate(transaction) {
      try {
        const request = recoveryRequest(transaction);
        const current = await observe(transaction, 'restore');
        // A dispatched batch may already have landed over a competing version.
        // Never silently resolve that collision as a lost acknowledgement.
        const saved = await storage.local.get<{
          transaction?: DeviceLocalVaultRecoveryTransactionV3;
        }>(ROUTING_CONFLICT_KEY);
        const collided =
          saved?.transaction?.transactionId === transaction.transactionId &&
          saved.transaction.portable?.proposedIdentity === transaction.portable.proposedIdentity;
        if (current.portableState === 'proposal') {
          if (collided) throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
          await restorePortable(transaction);
        }
        if (current.privacyState === 'forward') await restorePrivacy(request);
        const result = await observe(transaction, 'restore');
        return collided ? { ...result, observedConflict: true } : result;
      } catch (error) {
        if (error instanceof OptionsMutationError) throw error;
        throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
      }
    },
    async execute(command, applyCommand, quotaBytesPerItem, lifecycle) {
      if (command.kind === 'replace' && command.recoverySnapshot !== undefined)
        return restoreRoutingBackup(
          storage,
          command.replacement,
          quotaBytesPerItem,
          command.recoverySnapshot
        );
      for (let attempt = 0; attempt <= 2; attempt += 1) {
        const { raw: stored, pages } = repository.readForMutation
          ? await repository.readForMutation()
          : { raw: await repository.readRaw(), pages: undefined };
        const raw = rawObject(stored);
        const privacy = await local.ensureBaseline(raw);
        // An old paged snapshot must remain readable until an explicit shrink.
        // Even stripping a legacy privacy mirror would trigger an oversized write.
        if (command.kind === 'migrate' && (pages || !fitsPortableOptions(raw, quotaBytesPerItem)))
          return { raw, privacy, didWrite: false };
        if (
          pages &&
          command.kind === 'patch' &&
          !command.patches.some((patch) => patch.path[0] === 'vaultRouter')
        )
          throw new OptionsMutationError('OPTIONS_QUOTA_EXCEEDED');
        const mutation = applyCommand(
          { ...raw, privacyPreferences: structuredClone(privacy) },
          command
        );
        const privacyChanged = mutatesPrivacy(command);
        const nextPrivacy = privacyChanged
          ? decodeStoredOptions(mutation.next).runtime.privacyPreferences
          : privacy;
        const next = omitDeviceLocalPrivacy(mutation.next);
        const writePrivacy = containsDeviceLocalPrivacy(raw) || privacyChanged;
        const writePortable = !optionsValuesEqual(raw, next);
        const verification = portableVerification(mutation.verification, next);
        if (writePortable && !fitsPortableOptions(next, quotaBytesPerItem))
          throw new OptionsMutationError('OPTIONS_QUOTA_EXCEEDED');
        await lifecycle?.beforePortableDecision({
          portablePreimage: omitDeviceLocalPrivacy(raw),
          portableProposal: next,
          writeRequired: writePortable,
          verification,
          privacyRestoreTarget: privacy,
          privacyForwardTarget: nextPrivacy,
          privacyWriteRequired: writePrivacy
        });
        const journalled = (await lifecycle?.beforeForwardMutation()) === true;
        if (writePrivacy) await local.begin();
        if (!writePortable) {
          try {
            if (writePrivacy) await local.commit(nextPrivacy);
          } catch {
            await rollback();
            throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
          }
          return { raw: next, privacy: nextPrivacy, didWrite: writePrivacy };
        }
        try {
          if (pages) await migrateRoutingPages(storage, pages, next);
          else await repository.writeRaw(next);
          await yieldWrite();
          const readback = rawObject(await repository.readRaw());
          if (optionsVerificationMatches(readback, verification)) {
            try {
              if (writePrivacy) await local.commit(nextPrivacy);
            } catch {
              if (!journalled && containsDeviceLocalPrivacy(raw))
                await restoreMirror(storage, next, raw.privacyPreferences);
              await rollback();
              throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
            }
            return { raw: readback, privacy: nextPrivacy, didWrite: true };
          }
        } catch (error) {
          if (writePrivacy) await rollback();
          if (error instanceof OptionsMutationError) throw error;
          throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
        }
        if (writePrivacy) await rollback();
        if (journalled) throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
      }
      throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
    }
  };
}
