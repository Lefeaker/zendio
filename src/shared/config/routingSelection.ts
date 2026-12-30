import { OptionsMutationError } from '../types/optionsMutationMessages';
import { omitDeviceLocalPrivacy } from './deviceLocalPrivacy';
import { scrubDeviceLocalVaultBindings } from './deviceLocalVaultBindingProjection';
import { snapshotPlainStructuredData } from './losslessObjectBoundary';
import type {
  PlainStructuredObject as Item,
  PlainStructuredValue as Value
} from './losslessObjectBoundaryTypes';
import { record } from './routingCopies';
import { encodeStoredOptionsReplacement } from './storedOptionsCodec';
import { fitsPortableOptions } from './routingStorage';

function invalid(): never {
  throw new OptionsMutationError('OPTIONS_REPLACEMENT_REJECTED');
}

// Positions always refer to this exact decoded snapshot. Root rules precede
// per-vault lists. IDs can repeat, so do not use them for filtering.
export function validPositions(value: Value | undefined): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (n, i) =>
        typeof n === 'number' &&
        Number.isSafeInteger(n) &&
        n >= 0 &&
        (!i || Number(value[i - 1]) < n)
    )
  );
}

export function routingRows(source: Item) {
  const router = source.vaultRouter;
  if (!record(router) || !Array.isArray(router.vaults) || !router.vaults.every(record)) return [];
  return [router, ...router.vaults];
}

export function filterRouting(source: Item, positions: number[]) {
  if (!validPositions(positions)) return invalid();
  const next = structuredClone(source);
  let index = 0,
    kept = 0;
  for (const row of routingRows(next)) {
    if (row.rules === undefined) continue;
    if (!Array.isArray(row.rules)) return invalid();
    row.rules = row.rules.filter(() => {
      if (positions[kept] !== index++) return false;
      kept++;
      return true;
    });
  }
  if (kept !== positions.length) return invalid();
  return next;
}

// The picker measures the same canonical, scrubbed envelope as the writer.
export function portableBackup(backup: Value | object | undefined, requireRouter = false) {
  const encoded = encodeStoredOptionsReplacement(backup);
  if (!encoded.success || (requireRouter && !encoded.value.vaultRouter?.vaults.length))
    return invalid();
  const clean = snapshotPlainStructuredData(scrubDeviceLocalVaultBindings(encoded.value));
  if (!clean.ok || !record(clean.value)) return invalid();
  return omitDeviceLocalPrivacy(clean.value);
}
export function validatedBackup(
  backup: Value | object | undefined,
  quota: number,
  requireRouter = false
) {
  const raw = portableBackup(backup, requireRouter);
  if (!fitsPortableOptions(raw, quota)) throw new OptionsMutationError('OPTIONS_QUOTA_EXCEEDED');
  return raw;
}
