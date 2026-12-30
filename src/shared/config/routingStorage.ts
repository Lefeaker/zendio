import { OptionsMutationError } from '../types/optionsMutationMessages';
import type { StorageAreaService } from '../../platform/interfaces/storage';
import { parseBoundedJson, snapshotPlainStructuredData } from './losslessObjectBoundary';
import type {
  PlainStructuredObject as Item,
  PlainStructuredValue as Value
} from './losslessObjectBoundaryTypes';

// The 48 KiB limit applies only to existing experimental snapshots.
export const SYNC_ITEM_BYTES = 8192;
export const ROUTED_OPTIONS_BYTES = 48 * 1024;
const PAGE = 7680;
const PREFIX = 'zendio.vaultRules.v1.';
const MARKER = '__zendioVaultRulesV1';
const MAX_PAGES = 9;
const encoder = new TextEncoder();
const record = (v: Value | undefined): v is Item =>
  !!v && typeof v === 'object' && !Array.isArray(v);
export function optionsEnvelopeBytes(options: Item): number {
  return encoder.encode(JSON.stringify({ options })).byteLength;
}
const pageKey = (i: number) => PREFIX + i;
export const isRulePage = (key: string) => key.startsWith(PREFIX);

export class IncompleteRoutingError extends OptionsMutationError {
  constructor(readonly snapshotId?: string) {
    super('OPTIONS_STORAGE_FAILURE');
    this.name = 'IncompleteRoutingError';
  }
}
function fail(): never {
  throw new IncompleteRoutingError();
}

export function pagedRouter(root: Value | undefined) {
  return record(root) && record(root.vaultRouter) && MARKER in root.vaultRouter
    ? root.vaultRouter
    : null;
}
function rulePageKeys(root: Value | undefined): string[] {
  const router = pagedRouter(root);
  if (!router) return [];
  const ref = router[MARKER];
  if (
    !record(ref) ||
    typeof ref.count !== 'number' ||
    !Number.isInteger(ref.count) ||
    ref.count < 1 ||
    ref.count > MAX_PAGES ||
    typeof ref.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(ref.digest)
  )
    return fail();
  return Array.from({ length: ref.count }, (_, i) => pageKey(i));
}

// Preserve the historical preimage validation for an interrupted device-local
// transaction without granting permission to start another paged write.
function split(raw: Item) {
  const router = raw.vaultRouter;
  if (!record(router) || !Array.isArray(router.vaults) || MARKER in router) return null;
  if (
    [router, ...router.vaults].some(
      (row) => !record(row) || ('rules' in row && !Array.isArray(row.rules))
    )
  )
    return null;
  const groups: Value[] = [];
  function strip(row: Value): Item {
    if (!record(row) || ('rules' in row && !Array.isArray(row.rules))) return fail();
    const { rules, ...rest } = row;
    groups.push(rules ?? null);
    return rest;
  }
  const shell = strip(router);
  shell.vaults = router.vaults.map(strip);
  if (!groups.some((group) => Array.isArray(group) && group.length)) return null;
  const ids = router.vaults.map((v) => (record(v) ? v.id : null));
  const data = encoder.encode(JSON.stringify({ ids, groups }));
  const count = Math.ceil(data.length / ((PAGE / 4) * 3));
  if (count > MAX_PAGES) return null;
  const root = { ...raw, vaultRouter: { ...shell, [MARKER]: { count, digest: '0'.repeat(64) } } };
  if (
    optionsEnvelopeBytes(raw) > ROUTED_OPTIONS_BYTES ||
    optionsEnvelopeBytes(root) > SYNC_ITEM_BYTES
  )
    return null;
  return { root, data };
}

export function fitsLegacyRoutingSnapshot(raw: Item): boolean {
  return split(raw) !== null;
}

// Serialization only. The recovery owner must verify the durable journal and proposal.
export async function encodeLegacyRoutingPreimage(raw: Item): Promise<Item> {
  const plan = split(raw);
  if (!plan || optionsEnvelopeBytes(raw) <= SYNC_ITEM_BYTES) return fail();
  const { root, data } = plan;
  const ref = root.vaultRouter[MARKER];
  ref.digest = await digest(data);
  const entries: Item = { options: root };
  const stride = (PAGE / 4) * 3;
  for (let index = 0; index < ref.count; index++) {
    const part = btoa(String.fromCharCode(...data.subarray(index * stride, (index + 1) * stride)));
    entries[pageKey(index)] = { generation: ref.digest, index, part, checksum: checksum(part) };
  }
  return entries;
}

export function fitsPortableOptions(raw: Item, limit: number): boolean {
  return optionsEnvelopeBytes(raw) <= Math.min(SYNC_ITEM_BYTES, limit);
}

async function digest(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Every part carries its generation and position. HTTP content scripts can
// check both and the bytes without SubtleCrypto. Privileged readers also
// recompute the SHA-256 generation over the entire ordered payload.
function checksum(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  return value >>> 0;
}

export async function decodeRoutingStorage(
  root: Value,
  entries: Record<string, Value | undefined>
): Promise<Value> {
  const keys = rulePageKeys(root);
  if (!keys.length) return root;
  if (!record(root) || !record(root.vaultRouter)) return fail();
  const { [MARKER]: ref, ...router } = root.vaultRouter;
  if (!record(ref) || !Array.isArray(router.vaults)) return fail();
  const encoded = keys
    .map((key, index) => {
      const page = entries[key];
      if (
        !record(page) ||
        page.generation !== ref.digest ||
        page.index !== index ||
        typeof page.part !== 'string' ||
        !page.part.length ||
        page.part.length > PAGE ||
        (index + 1 < keys.length && page.part.length !== PAGE) ||
        page.checksum !== checksum(page.part)
      )
        return fail();
      return page.part;
    })
    .join('');
  let data: Uint8Array<ArrayBuffer>;
  let text: string;
  try {
    data = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return fail();
  }
  if (globalThis.crypto?.subtle && (await digest(data)) !== ref.digest) return fail();
  const parsed = parseBoundedJson(text, {
    maxUtf8Bytes: ROUTED_OPTIONS_BYTES
  });
  if (
    !parsed.ok ||
    !record(parsed.value) ||
    !Array.isArray(parsed.value.groups) ||
    parsed.value.groups.length !== router.vaults.length + 1 ||
    JSON.stringify(parsed.value.ids) !==
      JSON.stringify(router.vaults.map((v) => (record(v) ? v.id : null)))
  )
    return fail();
  const groups = parsed.value.groups;
  function restore(row: Value, i: number) {
    const rules = groups[i];
    if (!record(row) || 'rules' in row || (rules !== null && !Array.isArray(rules))) return fail();
    return rules === null ? row : { ...row, rules };
  }
  const vaults = router.vaults.map((row, i) => restore(row, i + 1));
  const value = { ...root, vaultRouter: { ...restore(router, 0), vaults } };
  const checked = snapshotPlainStructuredData(value, { maxUtf8Bytes: ROUTED_OPTIONS_BYTES });
  if (!checked.ok || optionsEnvelopeBytes(value) > ROUTED_OPTIONS_BYTES) return fail();
  return checked.value;
}

// The mutation coordinator is the single writer and reads its preimage before
// writing. The second read obtains the manifest and all parts in one snapshot.
export class SyncedOptionsStorage {
  constructor(private readonly area: StorageAreaService) {}
  async pageSnapshot(): Promise<Item> {
    const keys = ['options', ...Array.from({ length: MAX_PAGES }, (_, i) => pageKey(i))];
    const values = await this.area.getMany<Value>(keys);
    const snapshot: Item = {};
    for (const key of keys) if (values[key] !== undefined) snapshot[key] = values[key];
    return snapshot;
  }

  async read(): Promise<Value> {
    return (await this.readSnapshot()).raw;
  }

  async readSnapshot(): Promise<{ raw: Value; pages?: Item }> {
    const initial = await this.area.get<Value>('options');
    if (!pagedRouter(initial)) return { raw: initial ?? null };
    const entries = await this.pageSnapshot();
    const root = entries.options;
    if (root === undefined) return fail();
    try {
      const value = await decodeRoutingStorage(root, entries);
      return pagedRouter(root) ? { raw: value, pages: entries } : { raw: value };
    } catch (error) {
      if (!(error instanceof IncompleteRoutingError) || !globalThis.crypto?.subtle) throw error;
      // Only a digest crosses the message boundary, never the old credentials.
      throw new IncompleteRoutingError(await digest(encoder.encode(JSON.stringify(entries))));
    }
  }

  async damagedSnapshot(expectedId: string): Promise<Item> {
    const snapshot = await this.pageSnapshot();
    const root = snapshot.options;
    const conflict = new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
    if (!root || !pagedRouter(root)) throw conflict;
    if ((await digest(encoder.encode(JSON.stringify(snapshot)))) !== expectedId) throw conflict;
    try {
      await decodeRoutingStorage(root, snapshot);
    } catch (error) {
      if (!(error instanceof IncompleteRoutingError)) throw error;
      return snapshot;
    }
    throw conflict;
  }

  async write(raw: Item): Promise<void> {
    if (!fitsPortableOptions(raw, SYNC_ITEM_BYTES))
      throw new OptionsMutationError('OPTIONS_QUOTA_EXCEEDED');
    if (rulePageKeys(raw).length) return fail();
    await this.area.set('options', raw);
  }
}
