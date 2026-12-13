import { expect, it, vi } from 'vitest';
import { createMemoryStorageService } from '../../../src/platform/preview/memoryStorage';
import { ChromeOptionsRepository } from '../../../src/infrastructure/repositories/ChromeOptionsRepository';
import { OptionsMutationClient } from '../../../src/infrastructure/repositories/OptionsMutationClient';
import { createOptionsMutationCoordinator } from '../../../src/background/services/optionsMutationCoordinator';
import { createDeviceLocalPrivacyCommitter } from '../../../src/background/services/deviceLocalPrivacyCommitter';
import { handleOptionsMutationMessage } from '../../../src/background/listeners/optionsMutationMessages';
import { configureUsageAnalyticsQueueStorage } from '../../../src/background/services/analyticsEvents';
import {
  configureActivationAnalyticsStorage,
  trackActivationActiveDayIfNeeded
} from '../../../src/background/services/analyticsActivation';
import { createProductionStitchPersistence } from '../../../src/options/app/productionStitchPersistence';
import { clearAnalyticsDataAction } from '../../../src/options/app/actions/privacyConsentAction';
import { createInitialStitchState } from '../../../src/options/app/productionStitchStateMapper';
import { previewContent } from '../../../src/options/stitch/content';
import type { ProductionStitchPersistenceOptions } from '../../../src/options/app/productionStitchStorageTypes';
import type { IMessagingRepository } from '../../../src/shared/repositories/IMessagingRepository';
import type { MessagingService } from '../../../src/platform/interfaces/messaging';
import {
  configureAnalyticsConfigManager,
  GA4_CONFIG
} from '../../../src/shared/errors/analytics/analyticsConfig';
import type { CompleteOptions } from '../../../src/shared/types/options';

const storage = createMemoryStorageService();
const raw = new ChromeOptionsRepository(storage);
const coordinator = createOptionsMutationCoordinator(raw, {
  deviceLocalPrivacyCommitter: createDeviceLocalPrivacyCommitter(storage, raw)
});
const config = configureAnalyticsConfigManager(storage);
configureUsageAnalyticsQueueStorage(storage);
configureActivationAnalyticsStorage(storage.local);
const messaging: Pick<MessagingService, 'send'> & Pick<IMessagingRepository, 'send'> = {
  async send<T>(message: Parameters<MessagingService['send']>[0]): Promise<T> {
    return (await handleOptionsMutationMessage(coordinator, message)) as T;
  }
};

function mountedContext(snapshot: CompleteOptions, optionsRepository: OptionsMutationClient) {
  const draft = structuredClone(snapshot);
  const state = createInitialStitchState(previewContent);
  const dependencies: Partial<ProductionStitchPersistenceOptions> = {
    getDraft: () => draft,
    getState: () => state,
    isActive: () => true,
    optionsRepository,
    messagingRepository: { ...messaging, onMessage: () => () => undefined }
  };
  return createProductionStitchPersistence(dependencies as ProductionStitchPersistenceOptions);
}

it('merges each Options tab checkbox with the latest committed privacy state', async () => {
  await config.setUserConsent({ analytics: true, errorReporting: false });
  const a = new OptionsMutationClient(raw, messaging);
  const b = new OptionsMutationClient(raw, messaging);
  const initial = await a.get();
  const tabA = mountedContext(initial, a);
  const tabB = mountedContext(initial, b);
  await Promise.all([
    tabA.persistPrivacyPreference('analytics', false),
    tabB.persistPrivacyPreference('errorReporting', true)
  ]);
  await expect(storage.local.get(GA4_CONFIG.STORAGE_KEYS.USER_CONSENT)).resolves.toMatchObject({
    analytics: false,
    errorReporting: true
  });
  await expect(a.get()).resolves.toMatchObject({
    privacyPreferences: { analytics: false, errorReporting: true, debugMode: false }
  });
});

it('clears committed consent, old identifiers and pending activation before a queued opt-in', async () => {
  await config.setUserConsent({ analytics: true, errorReporting: true });
  await config.initialize();
  const previousClientId = config.getConfig().clientId ?? '';
  expect(previousClientId).toBeTruthy();
  let finishTracked!: (tracked: boolean) => void;
  const trackEvent = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finishTracked = resolve;
      })
  );
  const activation = trackActivationActiveDayIfNeeded({ clientId: previousClientId, trackEvent });
  await vi.waitFor(() => expect(trackEvent).toHaveBeenCalledOnce());

  let finishRemoval!: () => void;
  const removalGate = new Promise<void>((resolve) => {
    finishRemoval = resolve;
  });
  const entered = vi.fn();
  const remove = storage.local.remove.bind(storage.local);
  const removeSpy = vi.spyOn(storage.local, 'remove').mockImplementation(async (keys) => {
    if (Array.isArray(keys) && keys.includes(GA4_CONFIG.STORAGE_KEYS.CLIENT_ID)) {
      entered();
      await removalGate;
    }
    await remove(keys);
  });
  try {
    const clearing = clearAnalyticsDataAction(messaging);
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    const optIn = new OptionsMutationClient(raw, messaging).patch({
      path: ['privacyPreferences', 'analytics'],
      value: true
    });
    await expect(storage.local.get(GA4_CONFIG.STORAGE_KEYS.USER_CONSENT)).resolves.toMatchObject({
      analytics: false,
      errorReporting: false
    });
    finishRemoval();
    await expect(clearing).resolves.toEqual({
      analytics: false,
      errorReporting: false,
      debugMode: false
    });
    await expect(optIn).resolves.toMatchObject({
      privacyPreferences: { analytics: true, errorReporting: false, debugMode: false }
    });
    finishTracked(true);
    await activation;
    await expect(storage.local.get(GA4_CONFIG.STORAGE_KEYS.CLIENT_ID)).resolves.toBeUndefined();
    await expect(
      storage.local.get(GA4_CONFIG.STORAGE_KEYS.ACTIVATION_STATE)
    ).resolves.toBeUndefined();
    await config.initialize();
    expect(config.getConfig().clientId).not.toBe(previousClientId);
    expect(config.getConfig().userConsent?.analytics).toBe(true);
  } finally {
    finishRemoval();
    finishTracked(false);
    removeSpy.mockRestore();
  }
});
