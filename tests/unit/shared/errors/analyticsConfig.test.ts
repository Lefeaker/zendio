import { beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  StorageAreaService,
  StorageService
} from '../../../../src/platform/interfaces/storage';

function createStorageService(): StorageService {
  const localStore = new Map<string, unknown>();
  const local: StorageAreaService = {
    get: vi.fn(
      async <T>(key: string) => localStore.get(key) as T | undefined
    ) as StorageAreaService['get'],
    set: vi.fn(async <T>(key: string, value: T) => {
      localStore.set(key, value);
    }) as StorageAreaService['set'],
    getMany: vi.fn(<T>(keys: string[]) =>
      Promise.resolve(
        Object.fromEntries(keys.map((key) => [key, localStore.get(key) as T | undefined]))
      )
    ) as StorageAreaService['getMany'],
    setMany: vi.fn(
      async <T>(_entries: Record<string, T>) => undefined
    ) as StorageAreaService['setMany'],
    remove: vi.fn(async (key: string | string[]) => {
      const keys = Array.isArray(key) ? key : [key];
      keys.forEach((entry) => localStore.delete(entry));
    }) as StorageAreaService['remove'],
    clear: vi.fn(async () => {
      localStore.clear();
    }) as StorageAreaService['clear'],
    watchKey: vi.fn(() => () => undefined) as StorageAreaService['watchKey'],
    watchAll: vi.fn(() => () => undefined) as StorageAreaService['watchAll']
  };

  const sync: StorageAreaService = {
    get: vi.fn(async <T>() => undefined as T | undefined) as StorageAreaService['get'],
    set: vi.fn(async <T>(_key: string, _value: T) => undefined) as StorageAreaService['set'],
    getMany: vi.fn(
      async <T>() => ({}) as Record<string, T | undefined>
    ) as StorageAreaService['getMany'],
    setMany: vi.fn(
      async <T>(_entries: Record<string, T>) => undefined
    ) as StorageAreaService['setMany'],
    remove: vi.fn(async () => undefined) as StorageAreaService['remove'],
    clear: vi.fn(async () => undefined) as StorageAreaService['clear'],
    watchKey: vi.fn(() => () => undefined) as StorageAreaService['watchKey'],
    watchAll: vi.fn(() => () => undefined) as StorageAreaService['watchAll']
  };

  return {
    local,
    sync
  };
}

const forbiddenSecretFieldPattern = new RegExp(
  [
    ['api', 'secret'].join('_'),
    ['GA', 'API', 'SECRET'].join('_'),
    ['AIIINOB', 'GA', 'API', 'SECRET'].join('_')
  ].join('|'),
  'i'
);

describe('analyticsConfig', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it('requires explicit storage configuration before resolving the singleton', async () => {
    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');

    expect(() => module.getAnalyticsConfigManager()).toThrow(
      '[Analytics Config] StorageService is not configured.'
    );
  });

  it('uses the configured storage service to initialize analytics state', async () => {
    const storage = createStorageService();
    await storage.local.set('analytics_user_consent', {
      analytics: true,
      errorReporting: true,
      timestamp: 100,
      version: '1.0'
    });
    await storage.local.set('analytics_config', {
      debugMode: true
    });

    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();

    const config = manager.getConfig();
    expect(config.debugMode).toBe(true);
    expect(config.enabled).toBe(true);
    expect(module.DEFAULT_ANALYTICS_CONFIG.measurementId).toBe('G-XXXXXXXXXX');
    expect(config.transportMode).toBe('disabled');
    expect(config.proxyEndpoint).toBeUndefined();
    expect(config.clientId).toMatch(/^ext-/);
    expect(config.sessionId).toBeTruthy();
    expect(storage.local.set).toHaveBeenCalledWith('analytics_client_id', expect.any(String));
    expect(storage.local.set).toHaveBeenCalledWith('analytics_session_id', expect.any(String));
  });

  it('normalizes stored debug mode off when the production build disables the control', async () => {
    vi.stubGlobal('__DEV__', false);
    const storage = createStorageService();
    await storage.local.set('analytics_user_consent', {
      analytics: true,
      errorReporting: true,
      timestamp: 100,
      version: '1.0'
    });
    await storage.local.set('analytics_config', {
      debugMode: true
    });

    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();

    expect(manager.getConfig().debugMode).toBe(false);
  });

  it('creates client and session ids locally before consent while keeping sends disabled', async () => {
    const storage = createStorageService();

    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();

    const config = manager.getConfig();
    expect(config.enabled).toBe(false);
    expect(config.userConsent).toBeUndefined();
    expect(config.clientId).toMatch(/^ext-/);
    expect(config.sessionId).toBeTruthy();
    await expect(storage.local.get('analytics_client_id')).resolves.toBe(config.clientId);
    await expect(storage.local.get('analytics_session_id')).resolves.toBe(config.sessionId);
  });

  it('reads public GA build globals without adding secret fields', async () => {
    vi.stubGlobal('__ZENDIO_GA_MEASUREMENT_ID__', 'G-BUILD1234');
    vi.stubGlobal('__ZENDIO_GA_TRANSPORT_MODE__', 'proxy');
    vi.stubGlobal('__ZENDIO_GA_PROXY_ENDPOINT__', 'https://analytics.example.test/collect');

    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');

    expect(module.DEFAULT_ANALYTICS_CONFIG).toMatchObject({
      measurementId: 'G-BUILD1234',
      transportMode: 'proxy',
      proxyEndpoint: 'https://analytics.example.test/collect'
    });
    expect(JSON.stringify(module.DEFAULT_ANALYTICS_CONFIG)).not.toMatch(
      forbiddenSecretFieldPattern
    );
  });

  it('uses declared build routing over a cached disabled config without changing consent or identity', async () => {
    vi.stubGlobal('__DEV__', false);
    vi.stubGlobal('__ZENDIO_GA_MEASUREMENT_ID__', 'G-BUILD1234');
    vi.stubGlobal('__ZENDIO_GA_TRANSPORT_MODE__', 'proxy');
    vi.stubGlobal('__ZENDIO_GA_PROXY_ENDPOINT__', 'https://analytics.example.test/collect');
    const storage = createStorageService();
    const consent = { analytics: true, errorReporting: false, timestamp: 100, version: '1.0' };
    await storage.local.set('analytics_user_consent', consent);
    await storage.local.set('analytics_client_id', 'ext-existing-client');
    await storage.local.set('analytics_session_id', 'existing-session-id');
    await storage.local.set('analytics_config', {
      measurementId: 'G-XXXXXXXXXX',
      transportMode: 'disabled',
      batchSize: 4
    });
    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({
      enabled: true,
      measurementId: 'G-BUILD1234',
      transportMode: 'proxy',
      proxyEndpoint: 'https://analytics.example.test/collect',
      batchSize: 4,
      clientId: 'ext-existing-client',
      sessionId: 'existing-session-id',
      userConsent: consent
    });
    await manager.updateConfig({
      measurementId: 'G-STALE1234',
      transportMode: 'disabled',
      proxyEndpoint: 'https://stale.example.test/collect',
      batchSize: 6
    });
    await manager.refreshFromStorage();
    expect(manager.getConfig()).toMatchObject({
      measurementId: 'G-BUILD1234',
      transportMode: 'proxy',
      proxyEndpoint: 'https://analytics.example.test/collect',
      batchSize: 6
    });
    await expect(storage.local.get('analytics_user_consent')).resolves.toEqual(consent);
    await manager.setUserConsent({ analytics: false, errorReporting: false });
    await manager.refreshFromStorage();
    expect(manager.getConfig()).toMatchObject({
      enabled: false,
      userConsent: { analytics: false, errorReporting: false }
    });
    expect(manager.getConfig().clientId).toBe('ext-existing-client');
  });

  it('does not fall back to an old proxy when the build explicitly disables telemetry', async () => {
    vi.stubGlobal('__DEV__', false);
    vi.stubGlobal('__ZENDIO_GA_TRANSPORT_MODE__', 'disabled');
    const storage = createStorageService();
    await storage.local.set('analytics_config', {
      measurementId: 'G-OLD1234',
      transportMode: 'proxy',
      proxyEndpoint: 'https://old.example.test/collect'
    });
    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();
    expect(manager.getConfig().transportMode).toBe('disabled');
    expect(manager.getConfig().proxyEndpoint).toBeUndefined();
    expect(manager.getConfig().enabled).toBe(false);
  });

  it('creates deterministic analytics ids and redacts them for safe status output', async () => {
    const identityModule = await import('../../../../src/shared/analytics/analyticsIdentity');

    expect(
      identityModule.createAnalyticsClientId(
        () => 1700000000000,
        () => 0.123456789
      )
    ).toBe('ext-loyw3v28-4fzzzxjyl');
    expect(
      identityModule.createAnalyticsSessionId(
        () => 1700000000000,
        () => 0.987654321
      )
    ).toBe('loyw3v28-zk000');
    expect(identityModule.redactAnalyticsIdentity('ext-loyw3v28-4fzzzxjyl')).toBe('ext-loyw3v...');
    expect(identityModule.redactAnalyticsIdentity(undefined)).toBeUndefined();
  });

  it('normalizes runtime consent and event-scoped sendability through shared helpers', async () => {
    const runtimeConfigModule =
      await import('../../../../src/shared/analytics/analyticsRuntimeConfig');

    const errorOnlyRuntimeConfig = runtimeConfigModule.createAnalyticsTransportConfig({
      enabled: false,
      debugMode: false,
      measurementId: 'G-ERROR1234',
      transportMode: 'proxy',
      proxyEndpoint: 'https://analytics.example.test/ga4',
      clientId: 'client-1',
      sessionId: 'session-1',
      userConsent: {
        analytics: false,
        errorReporting: true,
        timestamp: 1,
        version: '1.0'
      },
      reportingInterval: 30000,
      maxErrorsPerSession: 50,
      batchSize: 10
    });

    expect(errorOnlyRuntimeConfig.enabled).toBe(true);
    expect(
      runtimeConfigModule.hasAnalyticsSendConsent(errorOnlyRuntimeConfig, 'extension_error')
    ).toBe(true);
    expect(
      runtimeConfigModule.hasAnalyticsSendConsent(errorOnlyRuntimeConfig, 'support_like_clicked')
    ).toBe(false);
  });

  it('keeps analytics config types in the neutral contract with no shared-to-errors edge', () => {
    const sharedModules = [
      'analyticsConsent.ts',
      'analyticsQueue.ts',
      'analyticsRuntimeConfig.ts',
      'analyticsTransport.ts'
    ];
    for (const fileName of sharedModules) {
      const source = readFileSync(resolve('src/shared/analytics', fileName), 'utf8');
      expect(source).toContain('analyticsConfigContract');
      expect(source).not.toContain('../errors/analytics/analyticsConfig');
    }

    const managerSource = readFileSync(
      resolve('src/shared/errors/analytics/analyticsConfig.ts'),
      'utf8'
    );
    expect(managerSource).toContain(
      "export type { AnalyticsConfig, UserConsent } from '../../analytics/analyticsConfigContract'"
    );
    expect(existsSync(resolve('src/shared/errors/analytics/analyticsConfig.template.ts'))).toBe(
      false
    );
  });

  it('retains the public proxy endpoint when stored config uses proxy-backed directDebug mode', async () => {
    vi.stubGlobal('__AIIINOB_GA_MEASUREMENT_ID__', 'G-BUILD1234');
    vi.stubGlobal('__AIIINOB_GA_TRANSPORT_MODE__', 'proxy');
    vi.stubGlobal('__AIIINOB_GA_PROXY_ENDPOINT__', 'https://analytics.example.test/collect');
    const storage = createStorageService();
    await storage.local.set('analytics_config', {
      transportMode: 'directDebug',
      debugMode: true
    });

    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();

    const config = manager.getConfig();
    expect(config).toMatchObject({
      transportMode: 'directDebug',
      debugMode: true,
      proxyEndpoint: 'https://analytics.example.test/collect'
    });
  });

  it('preserves an existing analytics session id across consecutive initializations', async () => {
    const storage = createStorageService();
    await storage.local.set('analytics_client_id', 'ext-existing-client');
    await storage.local.set('analytics_session_id', 'existing-session-id');
    vi.mocked(storage.local.set).mockClear();

    const firstModule = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const firstManager = firstModule.configureAnalyticsConfigManager(storage);
    await firstManager.initialize();

    expect(firstManager.getConfig().sessionId).toBe('existing-session-id');
    expect(
      vi.mocked(storage.local.set).mock.calls.some(([key]) => key === 'analytics_session_id')
    ).toBe(false);

    vi.resetModules();

    const secondModule = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const secondManager = secondModule.configureAnalyticsConfigManager(storage);
    await secondManager.initialize();

    expect(secondManager.getConfig().sessionId).toBe('existing-session-id');
    expect(
      vi.mocked(storage.local.set).mock.calls.some(([key]) => key === 'analytics_session_id')
    ).toBe(false);
  });

  it('refreshes runtime analytics config from storage without renewing an existing session', async () => {
    const storage = createStorageService();
    await storage.local.set('analytics_client_id', 'ext-existing-client');
    await storage.local.set('analytics_session_id', 'existing-session-id');
    await storage.local.set('analytics_user_consent', {
      analytics: true,
      errorReporting: false,
      timestamp: 100,
      version: '1.0'
    });
    await storage.local.set('analytics_config', {
      measurementId: 'G-REFRESH001',
      transportMode: 'proxy',
      proxyEndpoint: 'https://proxy.example.test/collect'
    });

    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();
    vi.mocked(storage.local.set).mockClear();

    await storage.local.set('analytics_user_consent', {
      analytics: false,
      errorReporting: true,
      timestamp: 200,
      version: '1.0'
    });
    await storage.local.set('analytics_config', {
      measurementId: 'G-REFRESH002',
      transportMode: 'directDebug',
      proxyEndpoint: 'https://debug.example.test/collect',
      debugMode: true
    });

    const config = await module.refreshAnalyticsConfig();

    expect(config.measurementId).toBe('G-REFRESH002');
    expect(config.transportMode).toBe('directDebug');
    expect(config.proxyEndpoint).toBe('https://debug.example.test/collect');
    expect(config.debugMode).toBe(true);
    expect(config.enabled).toBe(true);
    expect(config.userConsent).toMatchObject({
      analytics: false,
      errorReporting: true
    });
    expect(config.sessionId).toBe('existing-session-id');
    expect(
      vi.mocked(storage.local.set).mock.calls.some(([key]) => key === 'analytics_session_id')
    ).toBe(false);
  });

  it('does not publish older consent after a newer refresh has applied a revocation', async () => {
    const storage = createStorageService();
    const { AnalyticsConfigManager, GA4_CONFIG } =
      await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = new AnalyticsConfigManager(storage);
    await manager.setUserConsent({ analytics: true, errorReporting: false });
    const snapshot = await storage.local.getMany(Object.values(GA4_CONFIG.STORAGE_KEYS));
    let finishOldRead!: () => void;
    const delayed = new Promise<void>((resolve) => {
      finishOldRead = resolve;
    });
    const entered = vi.fn();
    vi.mocked(storage.local.getMany).mockImplementationOnce(async () => {
      entered();
      await delayed;
      return snapshot;
    });
    const older = manager.refreshFromStorage();
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    await storage.local.set(GA4_CONFIG.STORAGE_KEYS.USER_CONSENT, {
      analytics: false,
      errorReporting: false,
      timestamp: 100,
      version: '1.0'
    });
    await manager.refreshFromStorage();
    expect(manager.getConfig().userConsent?.analytics).toBe(false);
    finishOldRead();
    await older;
    expect(manager.getConfig().userConsent?.analytics).toBe(false);
  });

  it('refreshes current consent after a config write that overlapped an external revocation', async () => {
    const storage = createStorageService();
    const { AnalyticsConfigManager, GA4_CONFIG } =
      await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = new AnalyticsConfigManager(storage);
    await manager.setUserConsent({ analytics: true, errorReporting: false });
    let finishWrite!: () => void;
    const delayed = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const write = vi.fn();
    vi.mocked(storage.local.set).mockImplementationOnce(async () => {
      write();
      await delayed;
    });
    const updating = manager.updateConfig({ batchSize: 4 });
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    await storage.local.set(GA4_CONFIG.STORAGE_KEYS.USER_CONSENT, {
      analytics: false,
      errorReporting: false,
      timestamp: 101,
      version: '1.0'
    });
    finishWrite();
    await updating;
    expect(manager.getConfig().userConsent?.analytics).toBe(false);
  });

  it('clears consent, config, client id, and session id together', async () => {
    const storage = createStorageService();
    await storage.local.set('analytics_user_consent', {
      analytics: true,
      errorReporting: true,
      timestamp: 100,
      version: '1.0'
    });
    await storage.local.set('analytics_config', {
      measurementId: 'G-CLEAR001',
      transportMode: 'proxy',
      proxyEndpoint: 'https://proxy.example.test/collect'
    });
    await storage.local.set('analytics_error_queue', [
      {
        id: 'legacy-error-entry',
        eventName: 'extension_error',
        enqueuedAt: 100000,
        attemptCount: 0
      }
    ]);
    await storage.local.set('analytics_event_queue', [
      {
        id: 'usage-entry',
        eventName: 'support_dislike_clicked',
        enqueuedAt: 100001,
        attemptCount: 0
      }
    ]);
    await storage.local.set('analytics_activation_state', {
      clientId: 'client-1',
      firstConsentedActiveUtcDate: '2026-06-18',
      lastEmittedActiveUtcDate: '2026-06-18',
      emittedFlags: {
        extension_installed: true
      }
    });

    const module = await import('../../../../src/shared/errors/analytics/analyticsConfig');
    const manager = module.configureAnalyticsConfigManager(storage);
    await manager.initialize();

    expect(Object.values(module.GA4_CONFIG.STORAGE_KEYS)).toContain('analytics_activation_state');

    await manager.clearAllData();

    const clearedConfig = manager.getConfig();
    expect(clearedConfig.enabled).toBe(false);
    expect(clearedConfig.userConsent).toBeUndefined();
    expect(clearedConfig.clientId).toBeUndefined();
    expect(clearedConfig.sessionId).toBeUndefined();
    await expect(storage.local.get('analytics_user_consent')).resolves.toBeUndefined();
    await expect(storage.local.get('analytics_config')).resolves.toBeUndefined();
    await expect(storage.local.get('analytics_client_id')).resolves.toBeUndefined();
    await expect(storage.local.get('analytics_session_id')).resolves.toBeUndefined();
    await expect(storage.local.get('analytics_error_queue')).resolves.toBeUndefined();
    await expect(storage.local.get('analytics_event_queue')).resolves.toBeUndefined();
    await expect(storage.local.get('analytics_activation_state')).resolves.toBeUndefined();
  });
});
