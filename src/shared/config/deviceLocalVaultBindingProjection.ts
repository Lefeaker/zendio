import type { CompleteOptions, StoredOptions } from '../types/options';
import type { PlainStructuredObject, PlainStructuredValue } from './losslessObjectBoundaryTypes';
import {
  recoveryIdentity,
  type DeviceLocalVaultBinding as VaultBinding,
  type DeviceLocalVaultBindingSnapshot
} from './deviceLocalVaultRecoverySchema';
import { decodeStoredOptions } from './storedOptionsCodec';
import { resolveCanonicalVaultId } from './vaultRouterIdentity';
import {
  reconcileDeviceLocalVaultBindings,
  restBinding,
  vaultTargetDigest
} from './deviceLocalVaultTargets';
type VaultBindingBoundary = PlainStructuredValue | object | undefined;
const record = (value: VaultBindingBoundary): value is PlainStructuredObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const normalizeBinding = (value: VaultBindingBoundary): VaultBinding | null => {
  if (!record(value)) return null;
  const folderId = typeof value.folderId === 'string' ? value.folderId : '';
  const folderName = typeof value.folderName === 'string' ? value.folderName.trim() : '';
  return folderId && folderId === folderId.trim() && folderName
    ? {
        folderId,
        folderName,
        ...(recoveryIdentity(value.targetDigest) && { targetDigest: value.targetDigest })
      }
    : null;
};
const folderBinding = (value: VaultBindingBoundary) =>
  record(value)
    ? normalizeBinding({ folderId: value.localFolderId, folderName: value.localFolderName })
    : null;
const applyBinding = <T extends object>(value: T, binding?: VaultBinding): T => {
  const target = value as T &
    Partial<Record<'localFolderId' | 'localFolderName', string | undefined>>;
  delete target.localFolderId;
  delete target.localFolderName;
  if (binding)
    Object.assign(target, { localFolderId: binding.folderId, localFolderName: binding.folderName });
  return value;
};
export function normalizeDeviceLocalVaultBindingSnapshot(
  value: VaultBindingBoundary
): DeviceLocalVaultBindingSnapshot {
  const bindings = new Map<string, VaultBinding>();
  if (record(value) && value.version === 1 && record(value.bindings)) {
    for (const [id, candidate] of Object.entries(value.bindings)) {
      const binding = normalizeBinding(candidate);
      if (id.trim() && binding) bindings.set(id, binding);
    }
  }
  return { version: 1, bindings: Object.fromEntries(bindings) };
}
export function captureDeviceLocalVaultBindings(
  options: CompleteOptions,
  source: 'rest' | 'vaultRouter'
): DeviceLocalVaultBindingSnapshot {
  const bindings = new Map<string, VaultBinding>();
  for (const vault of options.vaultRouter?.vaults ?? []) {
    const binding = folderBinding(vault);
    if (vault.id.trim() && binding) bindings.set(vault.id, binding);
  }
  const rest = folderBinding(options.rest);
  if (rest && (source === 'rest' || !options.vaultRouter))
    bindings.set(resolveCanonicalVaultId(options.vaultRouter), rest);
  for (const [id, binding] of bindings) {
    const targetDigest = vaultTargetDigest(options, id, binding.folderId);
    if (targetDigest) bindings.set(id, { ...binding, targetDigest });
    else bindings.delete(id);
  }
  return { version: 1, bindings: Object.fromEntries(bindings) };
}
export function composeDeviceLocalVaultBindings(
  options: CompleteOptions,
  snapshot: DeviceLocalVaultBindingSnapshot
): CompleteOptions {
  const next = structuredClone(options);
  const active = reconcileDeviceLocalVaultBindings(options, snapshot);
  delete next.localFolderReview;
  if (Object.keys(active.bindings).length !== Object.keys(snapshot.bindings).length)
    next.localFolderReview = true;
  if (next.vaultRouter) {
    next.vaultRouter.vaults = next.vaultRouter.vaults.map((vault) =>
      applyBinding(
        vault,
        Object.prototype.hasOwnProperty.call(active.bindings, vault.id)
          ? active.bindings[vault.id]
          : undefined
      )
    );
  }
  applyBinding(next.rest, restBinding(next, active));
  return next;
}
export function scrubDeviceLocalVaultBindings(value: StoredOptions): StoredOptions;
export function scrubDeviceLocalVaultBindings(value: PlainStructuredObject): PlainStructuredObject;
export function scrubDeviceLocalVaultBindings(value: StoredOptions | PlainStructuredObject) {
  const next = { ...value } as PlainStructuredObject;
  delete next.localFolderReview;
  if (record(next.rest)) {
    next.rest = applyBinding({ ...next.rest });
  }
  if (record(next.vaultRouter) && Array.isArray(next.vaultRouter.vaults)) {
    next.vaultRouter = {
      ...next.vaultRouter,
      vaults: next.vaultRouter.vaults.map((candidate) => {
        if (!record(candidate)) return candidate;
        return applyBinding({ ...candidate });
      })
    };
  }
  return next;
}
export const composeRaw = (
  raw: PlainStructuredObject,
  snapshot: DeviceLocalVaultBindingSnapshot
) => {
  const next = scrubDeviceLocalVaultBindings(structuredClone(raw));
  const binding = restBinding(decodeStoredOptions(raw).runtime, snapshot);
  if (record(next.rest)) applyBinding(next.rest, binding);
  if (record(next.vaultRouter) && Array.isArray(next.vaultRouter.vaults)) {
    const seen = new Set<string>();
    next.vaultRouter.vaults = next.vaultRouter.vaults.map((candidate) => {
      if (!record(candidate) || typeof candidate.id !== 'string') return candidate;
      const binding =
        !seen.has(candidate.id) &&
        Object.prototype.hasOwnProperty.call(snapshot.bindings, candidate.id)
          ? snapshot.bindings[candidate.id]
          : undefined;
      seen.add(candidate.id);
      return applyBinding(candidate, binding);
    });
  }
  return next;
};
