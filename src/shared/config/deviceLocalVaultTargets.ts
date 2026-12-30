import { sha256Hex } from '../sessionDrafts/pageIdentity';
import type { CompleteOptions } from '../types/options';
import type { VaultConfig } from '../types/vault';
import { restEndpointsForVault } from '../vaultConnection';
import { resolveRestUrls } from './appConfig';
import { resolveCanonicalVaultId } from './vaultRouterIdentity';
import type { DeviceLocalVaultBindingSnapshot } from './deviceLocalVaultRecoverySchema';

export function sameVaultTarget(left: VaultConfig, right: VaultConfig): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.vault === right.vault &&
    left.httpsUrl === right.httpsUrl &&
    left.httpUrl === right.httpUrl &&
    left.apiKey === right.apiKey &&
    (left.enabled !== false) === (right.enabled !== false)
  );
}

function vaultTarget(options: CompleteOptions, id: string): VaultConfig | undefined {
  const rows = options.vaultRouter?.vaults;
  if (!rows?.length) {
    const { vault, apiKey } = options.rest;
    return id === 'default'
      ? { id, vault, name: vault, apiKey, ...restEndpointsForVault(options.rest) }
      : undefined;
  }
  const matches = rows.filter((row) => row.id === id);
  return matches.length === 1 && matches[0]?.enabled !== false ? matches[0] : undefined;
}

// Include the device-local handle and the compatibility family. Splitting
// duplicate legacy IDs must not silently award the first row an old handle.
export function vaultTargetDigest(options: CompleteOptions, id: string, folderId: string) {
  const row = vaultTarget(options, id);
  if (!row) return undefined;
  const family =
    options.vaultRouter?.vaults
      .map((v) => v.id)
      .filter((other) => other.startsWith(id + '~legacy-duplicate-'))
      .sort() ?? [];
  return sha256Hex(
    JSON.stringify([
      'zendio.local-folder.v1',
      id,
      folderId,
      row.name,
      row.vault,
      row.httpsUrl,
      row.httpUrl,
      row.apiKey,
      family
    ])
  );
}

export function restBinding(options: CompleteOptions, snapshot: DeviceLocalVaultBindingSnapshot) {
  const id = resolveCanonicalVaultId(options.vaultRouter);
  const vault = vaultTarget(options, id);
  const rest = options.rest;
  const endpoints = restEndpointsForVault(rest);
  if (
    !vault ||
    vault.vault !== rest.vault ||
    vault.apiKey !== rest.apiKey ||
    vault.httpUrl !== endpoints.httpUrl ||
    vault.httpsUrl !== endpoints.httpsUrl
  )
    return undefined;
  return Object.prototype.hasOwnProperty.call(snapshot.bindings, id)
    ? snapshot.bindings[id]
    : undefined;
}

export function reconcileDeviceLocalVaultBindings(
  options: CompleteOptions,
  snapshot: DeviceLocalVaultBindingSnapshot
): DeviceLocalVaultBindingSnapshot {
  return {
    version: 1,
    bindings: Object.fromEntries(
      Object.entries(snapshot.bindings).filter(
        ([id, binding]) =>
          binding.targetDigest &&
          binding.targetDigest === vaultTargetDigest(options, id, binding.folderId)
      )
    )
  };
}

export function keepExistingVaultIds(
  options: CompleteOptions,
  snapshot: DeviceLocalVaultBindingSnapshot
): DeviceLocalVaultBindingSnapshot {
  const ids = new Set(options.vaultRouter?.vaults.map((row) => row.id) ?? ['default']);
  return {
    version: 1,
    bindings: Object.fromEntries(Object.entries(snapshot.bindings).filter(([id]) => ids.has(id)))
  };
}

// A local-only setup can clear the two prefilled addresses in separate saves.
// Recheck the old authorization against the proposed row with only those
// addresses put back. A changed identity or duplicate family still fails.
function clearedUnusedDefaults(
  before: CompleteOptions,
  after: CompleteOptions,
  id: string,
  folderId: string
) {
  const old = vaultTarget(before, id);
  const next = vaultTarget(after, id);
  const router = after.vaultRouter;
  if (!old || !next || !router || old.apiKey !== '' || next.apiKey !== '') return false;
  const defaults = resolveRestUrls();
  for (const key of ['httpsUrl', 'httpUrl'] as const) {
    if (old[key] !== '' && old[key] !== defaults[key]) return false;
    if (next[key] !== '' && next[key] !== old[key]) return false;
  }
  const vaults = router.vaults.map((row) =>
    row === next ? { ...row, httpsUrl: old.httpsUrl, httpUrl: old.httpUrl } : row
  );
  return (
    vaultTargetDigest(before, id, folderId) ===
    vaultTargetDigest({ ...after, vaultRouter: { ...router, vaults } }, id, folderId)
  );
}

// A settings patch can echo composed fields back to the coordinator. It cannot
// authorize a known directory for a different vault. A fresh picker selection
// has a fresh folderId. Preserve dormant entries until explicitly replaced.
export function retainVaultAuthorizations(
  options: CompleteOptions,
  previous: DeviceLocalVaultBindingSnapshot,
  active: DeviceLocalVaultBindingSnapshot,
  requested: DeviceLocalVaultBindingSnapshot,
  patchedFrom?: CompleteOptions
): DeviceLocalVaultBindingSnapshot {
  const bindings = new Map(Object.entries(requested.bindings));
  const known = new Set(Object.values(previous.bindings).map((b) => b.folderId));
  for (const [id, binding] of bindings) {
    if (known.has(binding.folderId)) bindings.delete(id);
  }
  for (const [id, binding] of Object.entries(keepExistingVaultIds(options, previous).bindings)) {
    if (bindings.has(id)) continue;
    const proposed = requested.bindings[id];
    if (
      patchedFrom &&
      active.bindings[id]?.folderId === binding.folderId &&
      proposed?.folderId === binding.folderId &&
      proposed.targetDigest !== binding.targetDigest &&
      clearedUnusedDefaults(patchedFrom, options, id, binding.folderId)
    ) {
      bindings.set(id, proposed);
      continue;
    }
    if (
      !Object.prototype.hasOwnProperty.call(active.bindings, id) ||
      requested.bindings[id]?.folderId === binding.folderId ||
      binding.targetDigest !== vaultTargetDigest(options, id, binding.folderId)
    ) {
      bindings.set(id, binding);
    }
  }
  return { version: 1, bindings: Object.fromEntries(bindings) };
}
