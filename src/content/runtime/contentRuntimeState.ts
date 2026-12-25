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
  withSelectionConfig(action: () => void): void;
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
  let awaitingSnapshot = false;
  let pendingSelection: (() => void) | null = null;
  let stopOptionsSubscription: (() => void) | null = null;

  function applyFragmentConfig(config: FragmentClipperOptions): void {
    fragmentClipperConfig = config;
    selectionModifierTrigger.reset();
    awaitingSnapshot = false;
    const selection = pendingSelection;
    pendingSelection = null;
    selection?.();
  }

  const startOptionsSubscription = (): void => {
    if (stopOptionsSubscription) {
      return;
    }
    awaitingSnapshot = true;
    let active = true;
    const unsubscribe = optionsRepository.onChange((snapshot) => {
      if (!active) return;
      configRevision += 1;
      applyFragmentConfig(normalizeFragmentConfig(snapshot.fragmentClipper));
    });
    stopOptionsSubscription = () => {
      active = false;
      unsubscribe();
    };
  };

  const stopOptionsSubscriptionIfNeeded = (): void => {
    configRevision += 1;
    pendingSelection = null;
    awaitingSnapshot = false;
    stopOptionsSubscription?.();
    stopOptionsSubscription = null;
  };

  async function refreshFragmentConfig(): Promise<void> {
    const revision = ++configRevision;
    const next = await loadFragmentConfig(optionsRepository);
    if (revision !== configRevision) return;
    applyFragmentConfig(next);
  }

  const handlePageHide = (event: PageTransitionEvent): void => {
    if (event.isTrusted) stopOptionsSubscriptionIfNeeded();
  };

  function startOptionsLifecycle(): void {
    if (lifecycleStarted) return;
    lifecycleStarted = true;
    startOptionsSubscription();

    window.addEventListener('pageshow', startOptionsSubscription, { passive: true });
    window.addEventListener('pagehide', handlePageHide, { passive: true });
  }

  function stopOptionsLifecycle(): void {
    lifecycleStarted = false;
    stopOptionsSubscriptionIfNeeded();
    window.removeEventListener('pageshow', startOptionsSubscription);
    window.removeEventListener('pagehide', handlePageHide);
  }

  function resetSelectionTracking(): void {
    selectionModifierTrigger.reset();
    lastSelectionSnapshot = null;
    pendingSelection = null;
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
    withSelectionConfig(action) {
      if (!awaitingSnapshot) {
        action();
        return;
      }
      if (!pendingSelection) void refreshFragmentConfig();
      pendingSelection = action;
    },
    startOptionsLifecycle,
    stopOptionsLifecycle,
    refreshFragmentConfig
  };
}
