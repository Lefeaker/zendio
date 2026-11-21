import type { FragmentClipperOptions } from '../../shared/types/options';
import {
  DEFAULT_FRAGMENT_CONFIG,
  loadFragmentConfig,
  normalizeFragmentConfig
} from '../clipper/services/fragmentConfig';
import { SelectionModifierTrigger } from '../clipper/services/selectionModifierTrigger';
import type { SelectionSnapshot } from './contentSelectionTracker';
import type { IOptionsRepository } from '../../shared/repositories/IOptionsRepository';

export type ContentClipMode = 'full' | 'selection';

export interface ContentRuntimeState {
  getClipMode(): ContentClipMode;
  setClipMode(mode: ContentClipMode): void;
  getFragmentClipperConfig(): FragmentClipperOptions;
  getAutoSelectionInFlight(): boolean;
  setAutoSelectionInFlight(value: boolean): void;
  getSelectionModifierTrigger(): SelectionModifierTrigger;
  getLastSelectionSnapshot(): SelectionSnapshot | null;
  setLastSelectionSnapshot(snapshot: SelectionSnapshot | null): void;
  resetSelectionTracking(): void;
  startOptionsLifecycle(): void;
  stopOptionsLifecycle(): void;
  refreshFragmentConfig(): Promise<void>;
}

export interface CreateContentRuntimeStateOptions {
  optionsRepository: IOptionsRepository;
  window: Window;
}

export function createContentRuntimeState(
  options: CreateContentRuntimeStateOptions
): ContentRuntimeState {
  const { window } = options;
  const optionsRepository = options.optionsRepository;
  let clipMode: ContentClipMode = 'full';
  let fragmentClipperConfig = DEFAULT_FRAGMENT_CONFIG;
  let autoSelectionInFlight = false;
  const selectionModifierTrigger = new SelectionModifierTrigger();
  let lastSelectionSnapshot: SelectionSnapshot | null = null;
  let configRevision = 0;
  let lifecycleStarted = false;
  let stopOptionsSubscription: (() => void) | null = null;

  const startOptionsSubscription = (): void => {
    if (stopOptionsSubscription) {
      return;
    }
    let active = true;
    const unsubscribe = optionsRepository.onChange((snapshot) => {
      if (!active) return;
      configRevision += 1;
      fragmentClipperConfig = normalizeFragmentConfig(snapshot.fragmentClipper);
      selectionModifierTrigger.reset();
    });
    stopOptionsSubscription = () => {
      active = false;
      unsubscribe();
    };
  };

  const stopOptionsSubscriptionIfNeeded = (): void => {
    configRevision += 1;
    stopOptionsSubscription?.();
    stopOptionsSubscription = null;
  };

  async function refreshFragmentConfig(): Promise<void> {
    const revision = ++configRevision;
    const next = await loadFragmentConfig(optionsRepository);
    if (revision !== configRevision) return;
    fragmentClipperConfig = next;
    selectionModifierTrigger.reset();
  }

  const resumeOptionsSubscription = (): void => {
    const revision = configRevision;
    startOptionsSubscription();
    if (revision === configRevision) void refreshFragmentConfig();
  };

  const handlePageHide = (): void => {
    stopOptionsSubscriptionIfNeeded();
  };

  function startOptionsLifecycle(): void {
    if (lifecycleStarted) return;
    lifecycleStarted = true;
    resumeOptionsSubscription();

    window.addEventListener('pageshow', resumeOptionsSubscription, { passive: true });
    window.addEventListener('pagehide', handlePageHide, { passive: true });
  }

  function stopOptionsLifecycle(): void {
    lifecycleStarted = false;
    stopOptionsSubscriptionIfNeeded();
    window.removeEventListener('pageshow', resumeOptionsSubscription);
    window.removeEventListener('pagehide', handlePageHide);
  }

  function resetSelectionTracking(): void {
    selectionModifierTrigger.reset();
    lastSelectionSnapshot = null;
  }

  return {
    getClipMode: () => clipMode,
    setClipMode: (mode) => {
      clipMode = mode;
    },
    getFragmentClipperConfig: () => fragmentClipperConfig,
    getAutoSelectionInFlight: () => autoSelectionInFlight,
    setAutoSelectionInFlight: (value) => {
      autoSelectionInFlight = value;
    },
    getSelectionModifierTrigger: () => selectionModifierTrigger,
    getLastSelectionSnapshot: () => lastSelectionSnapshot,
    setLastSelectionSnapshot: (snapshot) => {
      lastSelectionSnapshot = snapshot;
    },
    resetSelectionTracking,
    startOptionsLifecycle,
    stopOptionsLifecycle,
    refreshFragmentConfig
  };
}
