import {
  keepExistingVaultIds,
  reconcileDeviceLocalVaultBindings,
  retainVaultAuthorizations
} from './deviceLocalVaultTargets';
import {
  composeRaw,
  composeDeviceLocalVaultBindings,
  captureDeviceLocalVaultBindings,
  scrubDeviceLocalVaultBindings
} from './deviceLocalVaultBindingProjection';
export {
  composeDeviceLocalVaultBindings,
  captureDeviceLocalVaultBindings,
  scrubDeviceLocalVaultBindings,
  normalizeDeviceLocalVaultBindingSnapshot
} from './deviceLocalVaultBindingProjection';
export { reconcileDeviceLocalVaultBindings } from './deviceLocalVaultTargets';
import { sameDeviceLocalVaultBindings } from './deviceLocalVaultBindingCommitter';
import { fitsPortableOptions } from './routingStorage';
import { plainStructuredDataEqual, snapshotPlainStructuredData } from './losslessObjectBoundary';
import type { PlainStructuredObject, PlainStructuredValue } from './losslessObjectBoundaryTypes';
import { decodeStoredOptions } from './storedOptionsCodec';
import { composeDeviceLocalPrivacy } from './deviceLocalPrivacy';
import type { DeviceLocalVaultCleanupJournal } from './deviceLocalVaultCleanupJournal';
import {
  asOptionsMutationError,
  deviceLocalVaultRecoveryCode,
  type DeviceLocalPrivacyCommitter,
  type DeviceLocalVaultBindingRepository,
  type OptionsRawStorageRepository,
  type OptionsMutationVerification
} from './deviceLocalVaultRecoveryTransaction';
import {
  OptionsMutationError,
  type OptionsMutationCommand,
  type OptionsMutationSuccessResult
} from '../types/optionsMutationMessages';
export {
  DEVICE_LOCAL_VAULT_BINDINGS_KEY,
  FOLDER_REVIEW_KEY
} from './deviceLocalVaultRecoverySchema';
type VaultBindingBoundary = PlainStructuredValue | object | undefined;
export type { DeviceLocalVaultBindingSnapshot } from './deviceLocalVaultRecoveryTransaction';
const record = (value: VaultBindingBoundary): value is PlainStructuredObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export function optionsRawSignature(raw: PlainStructuredObject): string {
  const bytes = new TextEncoder().encode(JSON.stringify(raw));
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul((hash ^ byte) >>> 0, 0x01000193) >>> 0;
  return `fnv1a32:${hash.toString(16).padStart(8, '0')}:${bytes.byteLength}`;
}
export function optionsValuesEqual(
  left: PlainStructuredValue | undefined,
  right: PlainStructuredValue | undefined
): boolean {
  if (left === undefined || right === undefined) return left === right;
  const result = plainStructuredDataEqual(left, right);
  return result.ok && result.equal;
}
export const readOptionsPath = (raw: PlainStructuredObject, path: readonly string[]) =>
  path.reduce<PlainStructuredValue | undefined>(
    (current, part) => (record(current) ? current[part] : undefined),
    raw
  );
export const optionsVerificationMatches = (
  raw: PlainStructuredObject,
  verification: OptionsMutationVerification
): boolean =>
  verification.kind === 'full'
    ? optionsValuesEqual(raw, verification.expected)
    : verification.expected.every(({ path, value }) =>
        optionsValuesEqual(readOptionsPath(raw, path), value)
      );
export async function executeDeviceLocalVaultBindingMutation(
  command: OptionsMutationCommand,
  context: {
    readonly repository: DeviceLocalVaultBindingRepository;
    readonly source: 'rest' | 'vaultRouter';
  } | null,
  committer: DeviceLocalPrivacyCommitter,
  quotaBytesPerItem: number,
  operationId: string,
  cleanupJournal: DeviceLocalVaultCleanupJournal | undefined,
  applyCommand: (
    raw: PlainStructuredObject,
    command: OptionsMutationCommand
  ) => { next: PlainStructuredObject; verification: OptionsMutationVerification }
): Promise<OptionsMutationSuccessResult | null> {
  if (!context) return null;
  const { repository: vaultRepository, source } = context;
  const previous = await vaultRepository
    .readVaultBindings()
    .catch(() => Promise.reject(new OptionsMutationError('OPTIONS_STORAGE_FAILURE')));
  let next = previous;
  let bindingsChanged = false;
  let lostGrant = false;
  let freshGrant = false;
  const apply = (raw: PlainStructuredObject, queued: OptionsMutationCommand) => {
    const before = decodeStoredOptions(raw).runtime;
    const active = reconcileDeviceLocalVaultBindings(before, previous);
    const mutation = applyCommand(composeRaw(raw, active), queued);
    const runtime = decodeStoredOptions(mutation.next).runtime;
    next = retainVaultAuthorizations(
      runtime,
      previous,
      active,
      captureDeviceLocalVaultBindings(runtime, source),
      queued.kind === 'patch' && queued.patches.some(({ path }) => path[0] === 'vaultRouter')
        ? before
        : undefined
    );
    bindingsChanged = !sameDeviceLocalVaultBindings(previous, next);
    // Another valid directory cannot stand in for the one removed by sync.
    // Record the reminder before cleanup, and clear it only after a fresh grant.
    lostGrant = Object.keys(previous.bindings).some(
      (id) =>
        !Object.prototype.hasOwnProperty.call(next.bindings, id) &&
        (!Object.prototype.hasOwnProperty.call(active.bindings, id) || queued.kind === 'replace')
    );
    freshGrant = Object.entries(next.bindings).some(
      ([id, binding]) => binding.folderId !== previous.bindings[id]?.folderId
    );
    const portable = scrubDeviceLocalVaultBindings(mutation.next);
    const verification: OptionsMutationVerification =
      mutation.verification.kind === 'full'
        ? { kind: 'full', expected: portable }
        : {
            kind: 'paths',
            expected: mutation.verification.expected.map(({ path }) => ({
              path,
              value: readOptionsPath(portable, path)
            }))
          };
    return { next: portable, verification };
  };
  let result: Awaited<ReturnType<DeviceLocalPrivacyCommitter['execute']>>;
  let recoveredCommit = false,
    prepared = false;
  try {
    result = await committer.execute(command, apply, quotaBytesPerItem, {
      beforePortableDecision: async (attempt) => {
        if (!bindingsChanged) return;
        if (!fitsPortableOptions(attempt.portablePreimage, quotaBytesPerItem)) {
          // The paged preimage cannot back a new journal. Defer only cleanup of
          // IDs absent on both sides to the next ordinary migration. The shrink
          // itself must not alter, reactivate or grant any directory authority.
          const onlyOrphans = [attempt.portablePreimage, attempt.portableProposal].every((raw) =>
            sameDeviceLocalVaultBindings(
              next,
              keepExistingVaultIds(decodeStoredOptions(raw).runtime, previous)
            )
          );
          if (!attempt.writeRequired || !onlyOrphans)
            throw new OptionsMutationError('OPTIONS_QUOTA_EXCEEDED');
          bindingsChanged = false;
          return;
        }
        if (lostGrant) await vaultRepository.setFolderReview?.(true);
        if (!cleanupJournal) return;
        await cleanupJournal.prepare({
          ...attempt,
          transactionId: operationId,
          previousBindings: previous,
          proposedBindings: next
        });
        prepared = true;
      },
      beforeForwardMutation: async () => {
        if (!cleanupJournal || !prepared) return false;
        await cleanupJournal.beginForward();
        return true;
      }
    });
  } catch (error) {
    try {
      const code = deviceLocalVaultRecoveryCode(error);
      const recovery = await cleanupJournal?.recover(false, code, true);
      if (!recovery) throw error;
      result = recovery;
      recoveredCommit = true;
    } catch (recoveryError) {
      throw asOptionsMutationError(recoveryError);
    }
  }
  try {
    if (!recoveredCommit && bindingsChanged)
      await (cleanupJournal?.recover(false, 'OPTIONS_STORAGE_FAILURE', true) ??
        vaultRepository.writeVaultBindings(next));
  } catch (error) {
    throw asOptionsMutationError(error);
  }
  let snapshot = decodeStoredOptions(result.raw).runtime;
  if (result.privacy) snapshot = composeDeviceLocalPrivacy(snapshot, result.privacy);
  const effective = result.restoredBindings ?? next;
  snapshot = composeDeviceLocalVaultBindings(snapshot, effective);
  if (await vaultRepository.readFolderReview?.()) {
    if (freshGrant && !lostGrant && !snapshot.localFolderReview)
      await vaultRepository.setFolderReview?.(false);
    else snapshot.localFolderReview = true;
  }
  return {
    snapshot,
    operationId,
    rawSignature: optionsRawSignature(result.raw),
    didWrite: result.didWrite || bindingsChanged
  };
}

export function normalizeRaw(value: PlainStructuredValue | null): PlainStructuredObject {
  if (value === null) return {};
  const snapshot = snapshotPlainStructuredData(value);
  if (!snapshot.ok || !record(snapshot.value))
    throw new OptionsMutationError('OPTIONS_MUTATION_REJECTED');
  return snapshot.value;
}
const hasVaultBindings = (
  repository: OptionsRawStorageRepository
): repository is OptionsRawStorageRepository & DeviceLocalVaultBindingRepository =>
  'readVaultBindings' in repository &&
  typeof repository.readVaultBindings === 'function' &&
  'writeVaultBindings' in repository &&
  typeof repository.writeVaultBindings === 'function';
export function resolveVaultContext(
  repository: OptionsRawStorageRepository,
  command: OptionsMutationCommand
): { repository: DeviceLocalVaultBindingRepository; source: 'rest' | 'vaultRouter' } | null {
  if (!hasVaultBindings(repository)) return null;
  if (
    command.kind === 'patch' &&
    !command.patches.some(({ path }) => path[0] === 'rest' || path[0] === 'vaultRouter')
  )
    return null;
  const source =
    command.kind === 'replace' && !('vaultRouter' in command.replacement) ? 'rest' : 'vaultRouter';
  return { repository, source };
}
