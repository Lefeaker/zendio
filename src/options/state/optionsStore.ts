import type { CompleteOptions, StoredOptions } from '../../shared/types/options';
import type { OptionsStore, OptionsStoreInputPatch, OptionsSubscriber } from './types';
import { omitLegacyRestRootDirFromOptions } from '../../shared/config/optionsMerger';
import {
  sanitizeStoredOptionsSnapshot,
  sanitizeVaultRouterConfig,
  sanitizeYamlConfigValue
} from '../../shared/config/optionsSanitizer';
import { setYamlConfigOverrides } from '../../shared/state/yamlConfigOverridesStore';
import { resolveRepository } from '../../shared/di/serviceRegistry';
import { DI_TOKENS } from '../../shared/di/tokens';
import type { IOptionsRepository } from '../../shared/repositories';
import { areStateValuesEqual, cloneStateValue } from './stateValue';
import type { OptionsPatch } from '../../shared/types/optionsMutationMessages';
import { STORED_OPTIONS_DELETE } from '../../shared/config/storedOptionsCodec';
import { isObjectRecord } from '../../shared/guards/object';

type MigrationMessageKey = 'yamlConfigMigrated';

// Options UI 主链固定走 IOptionsRepository，但延迟到实际调用时再解析，
// 避免模块加载阶段通过隐式 fallback 偷偷注册依赖。
let optionsRepository: IOptionsRepository | null = null;

function getOptionsRepository(): IOptionsRepository {
  if (!optionsRepository) {
    optionsRepository = resolveRepository<IOptionsRepository>(DI_TOKENS.IOptionsRepository);
  }
  return optionsRepository;
}

let pendingYamlMigrationNotice: MigrationMessageKey | null = null;
let publicationGeneration = 0;
let pendingLoad: Promise<void> | null = null;
let cachedSnapshot: StoredOptions | null = null;
let unsubscribeRepo: (() => void) | null = null;
let migrationWritebackTail: Promise<void> = Promise.resolve();
let repositoryObservationGeneration = 0;
const subscribers = new Set<OptionsSubscriber>();

function isDeletePatchValue(value: OptionsStoreInputPatch['value']): boolean {
  return (
    isObjectRecord(value) &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    '$zendio' in value &&
    value['$zendio'] === 'delete'
  );
}

function isYamlInputPatch(
  patch: OptionsStoreInputPatch
): patch is Extract<OptionsStoreInputPatch, { readonly path: readonly ['yamlConfig'] }> {
  return patch.path.length === 1 && patch.path[0] === 'yamlConfig';
}

function isVaultRouterPatch(
  patch: OptionsPatch
): patch is Extract<OptionsPatch, { readonly path: readonly ['vaultRouter'] }> {
  return patch.path.length === 1 && patch.path[0] === 'vaultRouter';
}

function normalizeMutationPatches(patches: readonly OptionsStoreInputPatch[]): {
  changed: boolean;
  patches: OptionsPatch[];
} {
  let changed = false;
  const normalized = patches.map((patch): OptionsPatch => {
    if (isYamlInputPatch(patch)) {
      const value = isDeletePatchValue(patch.value)
        ? STORED_OPTIONS_DELETE
        : (sanitizeYamlConfigValue(patch.value) ?? null);
      changed ||= !areStateValuesEqual(value, patch.value);
      return { path: ['yamlConfig'], value };
    }
    if (isDeletePatchValue(patch.value)) return patch;
    if (isVaultRouterPatch(patch)) {
      const value = sanitizeVaultRouterConfig(patch.value) ?? STORED_OPTIONS_DELETE;
      changed ||= !areStateValuesEqual(value, patch.value);
      return { path: ['vaultRouter'], value };
    }
    return patch;
  });
  return { changed, patches: normalized };
}

// The coordinator checks expected values against the decoded runtime, which already
// normalizes these fields. Never rewrite a different value that arrived on another page.
function writeBack(patches: readonly OptionsPatch[]): Promise<CompleteOptions> {
  return getOptionsRepository().patch(patches, patches);
}

function scheduleMigrationWriteback(patches: readonly OptionsPatch[], reason: string): void {
  if (patches.length === 0) return;
  const revision = publicationGeneration;
  migrationWritebackTail = migrationWritebackTail
    .then(async () => {
      if (revision !== publicationGeneration) return;
      await writeBack(patches);
      if (revision === publicationGeneration) registerYamlMigration(reason);
    })
    .catch((error) => {
      console.error('[optionsStore] migration writeback failed', error);
    });
}

const registerYamlMigration = (reason: string): void => {
  pendingYamlMigrationNotice = 'yamlConfigMigrated';
  console.info(`[optionsStore] YAML config overrides normalized (${reason})`);
};

export const consumeYamlMigrationNotice = (): MigrationMessageKey | null => {
  const notice = pendingYamlMigrationNotice;
  pendingYamlMigrationNotice = null;
  return notice;
};

function applySanitizedOptions(options: StoredOptions | CompleteOptions) {
  const { normalized, sanitizedYaml } = sanitizeStoredOptionsSnapshot(options);
  const withoutLegacyRootDir = omitLegacyRestRootDirFromOptions(normalized);
  const patches: OptionsPatch[] = [];
  if (
    normalized.vaultRouter !== undefined &&
    !areStateValuesEqual(options.vaultRouter, normalized.vaultRouter)
  ) {
    patches.push({ path: ['vaultRouter'], value: normalized.vaultRouter });
  }
  if (options.yamlConfig !== undefined && !areStateValuesEqual(options.yamlConfig, sanitizedYaml)) {
    patches.push({ path: ['yamlConfig'], value: sanitizedYaml });
  }
  return {
    normalized: withoutLegacyRootDir,
    sanitizedYaml,
    patches,
    changed:
      patches.length > 0 ||
      (options.vaultRouter !== undefined && normalized.vaultRouter === undefined) ||
      normalized.rest !== withoutLegacyRootDir.rest
  };
}

function emitSnapshot(snapshot: StoredOptions | null): boolean {
  // Even an equal acknowledgement or explicit clear supersedes an older read.
  publicationGeneration += 1;
  if (areStateValuesEqual(snapshot, cachedSnapshot)) {
    return false;
  }
  cachedSnapshot = snapshot ? cloneStateValue(snapshot) : null;
  const clone = cachedSnapshot ? cloneStateValue(cachedSnapshot) : undefined;
  subscribers.forEach((listener) => {
    try {
      listener(clone);
    } catch (error) {
      console.error('[optionsStore] subscriber error', error);
    }
  });
  return true;
}

function ensureRepositorySubscription(): void {
  if (unsubscribeRepo) {
    return;
  }
  const atSubscription = publicationGeneration;
  unsubscribeRepo = getOptionsRepository().onChange(
    (next) => {
      const { normalized, sanitizedYaml, patches } = applySanitizedOptions(next);
      setYamlConfigOverrides(sanitizedYaml);
      if (emitSnapshot(normalized)) repositoryObservationGeneration += 1;
      scheduleMigrationWriteback(patches, 'repository subscription');
    },
    () => publicationGeneration === atSubscription
  );
}

async function refreshSnapshot(isCurrent: () => boolean): Promise<void> {
  const options = await getOptionsRepository().get();
  if (!isCurrent()) return;
  let result = applySanitizedOptions(options);
  if (result.patches.length) {
    const acknowledged = await writeBack(result.patches);
    if (!isCurrent()) return;
    result = applySanitizedOptions(acknowledged);
    registerYamlMigration('load');
  }
  ensureRepositorySubscription();
  if (!isCurrent()) return;
  setYamlConfigOverrides(result.sanitizedYaml);
  if (isCurrent()) emitSnapshot(result.normalized);
}

export async function load(): Promise<StoredOptions> {
  const revision = publicationGeneration;
  const pending: Promise<void> = refreshSnapshot(
    () => pendingLoad === pending && revision === publicationGeneration
  );
  pendingLoad = pending;
  try {
    await pending;
    // When reads overlap, an older caller also needs the new result, even if it finished first.
    while (pendingLoad && pendingLoad !== pending && revision === publicationGeneration) {
      await pendingLoad;
    }
    const current = snapshot();
    if (!current) throw new Error('OPTIONS_LOAD_INVALIDATED');
    return current;
  } finally {
    if (pendingLoad === pending) pendingLoad = null;
  }
}

export async function save(patches: readonly OptionsStoreInputPatch[]): Promise<StoredOptions> {
  const mutation = normalizeMutationPatches(patches);
  const observationGenerationBeforeMutation = repositoryObservationGeneration;
  const acknowledged = await getOptionsRepository().patch(mutation.patches);
  const { normalized, sanitizedYaml, patches: writeback } = applySanitizedOptions(acknowledged);
  if (repositoryObservationGeneration === observationGenerationBeforeMutation) {
    setYamlConfigOverrides(sanitizedYaml);
    emitSnapshot(normalized);
    scheduleMigrationWriteback(writeback, 'mutation acknowledgement');
    if (mutation.changed) registerYamlMigration('mutation input');
  }
  return cloneStateValue(normalized);
}

export async function replacePersisted(
  options: StoredOptions | CompleteOptions
): Promise<StoredOptions> {
  const { normalized, sanitizedYaml, changed } = applySanitizedOptions(options);
  const observationGenerationBeforeReplacement = repositoryObservationGeneration;
  const replaced = await getOptionsRepository().replace(normalized);
  if (repositoryObservationGeneration === observationGenerationBeforeReplacement) {
    setYamlConfigOverrides(sanitizedYaml);
    emitSnapshot(replaced);
    if (changed) registerYamlMigration('strict replace');
  }
  return cloneStateValue(replaced);
}

export function snapshot(): StoredOptions | null {
  return cachedSnapshot ? cloneStateValue(cachedSnapshot) : null;
}

export function replace(options: StoredOptions | CompleteOptions | null): void {
  if (!options) {
    setYamlConfigOverrides(null);
    emitSnapshot(null);
    return;
  }
  const { normalized, sanitizedYaml, changed } = applySanitizedOptions(options);
  setYamlConfigOverrides(sanitizedYaml);
  emitSnapshot(normalized);
  if (changed) {
    registerYamlMigration('state replace');
  }
}

export function reset(): void {
  publicationGeneration += 1;
  pendingLoad = null;
  cachedSnapshot = null;
  setYamlConfigOverrides(null);
  pendingYamlMigrationNotice = null;
  optionsRepository = null;
  migrationWritebackTail = Promise.resolve();
  repositoryObservationGeneration += 1;
  if (unsubscribeRepo) {
    unsubscribeRepo();
    unsubscribeRepo = null;
  }
}

export function subscribe(listener: OptionsSubscriber): () => void {
  subscribers.add(listener);
  listener(cachedSnapshot ? cloneStateValue(cachedSnapshot) : undefined);
  ensureRepositorySubscription();
  return () => {
    subscribers.delete(listener);
  };
}

export const optionsStore: OptionsStore = {
  load,
  save,
  snapshot,
  replace,
  reset,
  subscribe
};

export default optionsStore;

export function getLegacyOptionsStore(): OptionsStore {
  return optionsStore;
}
