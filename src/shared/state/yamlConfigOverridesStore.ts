import { repositoryContainer, resolveRepository } from '../di/serviceRegistry';
import { DI_TOKENS } from '../di/tokens';
import type { IOptionsRepository } from '../repositories/IOptionsRepository';
import type { YamlConfigOverrides } from '../types/yamlConfig';
import { normalizeYamlConfigOverrides } from '../services/yamlConfigService';
import { cloneValue } from '../utils/cloneValue';

type OverridesListener = (overrides: YamlConfigOverrides | null) => void;

const listeners = new Set<OverridesListener>();
let overridesSnapshot: YamlConfigOverrides | null = null;
interface Subscription {
  canHydrate: boolean;
  unsubscribe?: () => void;
}
let subscription: Subscription | undefined;

const notifyListeners = (): void => {
  for (const listener of listeners) {
    try {
      listener(overridesSnapshot ? cloneValue(overridesSnapshot) : null);
    } catch (error) {
      console.error('[yamlConfigOverridesStore] Listener error', error);
    }
  }
};

const applyOverrides = (value: YamlConfigOverrides | null): void => {
  if (subscription) subscription.canHydrate = false;
  overridesSnapshot = value ? cloneValue(value) : null;
  notifyListeners();
};

const loadOptionsRepository = (): IOptionsRepository | 'not-registered' | null => {
  try {
    if (!repositoryContainer.has(DI_TOKENS.IOptionsRepository)) return 'not-registered';
    const repo = resolveRepository<IOptionsRepository>(DI_TOKENS.IOptionsRepository);
    if (typeof repo.get !== 'function' || typeof repo.onChange !== 'function') {
      console.warn('[yamlConfigOverridesStore] Options repository missing required methods');
      return null;
    }
    return repo;
  } catch (error) {
    console.warn('[yamlConfigOverridesStore] Options repository unavailable:', error);
    return null;
  }
};

const subscribeToOptionsRepository = (): void => {
  if (subscription) return;
  const current: Subscription = { canHydrate: true };
  subscription = current;
  const optionsRepository = loadOptionsRepository();
  if (optionsRepository === 'not-registered') {
    subscription = undefined;
    return;
  }
  if (!optionsRepository) return;
  void optionsRepository
    .get()
    .then((options) => {
      if (subscription !== current || !current.canHydrate) return;
      const normalized = normalizeYamlConfigOverrides(options.yamlConfig ?? null);
      applyOverrides(normalized);
    })
    .catch((error) => {
      console.warn('[yamlConfigOverridesStore] Failed to hydrate overrides from repository', error);
    });

  const unsubscribe = optionsRepository.onChange((snapshot) => {
    if (subscription !== current) return;
    const normalized = normalizeYamlConfigOverrides(snapshot?.yamlConfig ?? null);
    applyOverrides(normalized);
  });
  if (subscription === current) current.unsubscribe = unsubscribe;
  else unsubscribe();
};

// Give the composition root a chance to register the repository. Explicit
// callers subscribe synchronously so the initial callback precedes an edit.
queueMicrotask(subscribeToOptionsRepository);

export function getYamlConfigOverrides(): YamlConfigOverrides | null {
  subscribeToOptionsRepository();
  return overridesSnapshot ? cloneValue(overridesSnapshot) : null;
}

export function setYamlConfigOverrides(value: YamlConfigOverrides | null): void {
  subscribeToOptionsRepository();
  const normalized = normalizeYamlConfigOverrides(value);
  applyOverrides(normalized);
}

export function subscribeYamlConfigOverrides(listener: OverridesListener): () => void {
  subscribeToOptionsRepository();
  listeners.add(listener);
  listener(overridesSnapshot ? cloneValue(overridesSnapshot) : null);
  return () => {
    listeners.delete(listener);
  };
}

export function resetYamlConfigOverridesStore(): void {
  listeners.clear();
  overridesSnapshot = null;
  const previous = subscription;
  subscription = undefined;
  previous?.unsubscribe?.();
}
