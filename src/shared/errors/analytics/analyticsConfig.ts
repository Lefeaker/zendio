import type { StorageService } from '@platform/interfaces/storage';
import {
  isAnalyticsDebugModeControlAvailable,
  resolveAnalyticsDebugMode
} from '../../analytics/analyticsDebugModeCapability';
import {
  DEFAULT_ANALYTICS_MEASUREMENT_ID,
  readAnalyticsPublicBuildConfig
} from '../../analytics/analyticsEnvironment';
import {
  createAnalyticsClientId,
  createAnalyticsSessionId,
  redactAnalyticsIdentity
} from '../../analytics/analyticsIdentity';
import type { AnalyticsConfig, UserConsent } from '../../analytics/analyticsConfigContract';
import {
  normalizeStoredAnalyticsConfig,
  resolveAnalyticsRuntimeEnabled
} from '../../analytics/analyticsRuntimeConfig';

export type { AnalyticsConfig, UserConsent } from '../../analytics/analyticsConfigContract';

export const GA4_CONFIG = {
  MEASUREMENT_ID: DEFAULT_ANALYTICS_MEASUREMENT_ID,
  EVENT_NAMES: {
    ERROR: 'extension_error',
    USAGE: 'extension_usage',
    PERFORMANCE: 'extension_performance'
  },
  CUSTOM_PARAMS: {
    ERROR_CODE: 'error_code',
    ERROR_DOMAIN: 'error_domain',
    ERROR_SEVERITY: 'error_severity',
    EXTENSION_VERSION: 'extension_version',
    BROWSER_VERSION: 'browser_version',
    ERROR_CONTEXT: 'error_context',
    USER_AGENT_HASH: 'user_agent_hash',
    SESSION_DURATION: 'session_duration',
    FEATURE_USED: 'feature_used',
    PERFORMANCE_METRIC: 'performance_metric'
  },
  STORAGE_KEYS: {
    USER_CONSENT: 'analytics_user_consent',
    CONFIG: 'analytics_config',
    CLIENT_ID: 'analytics_client_id',
    SESSION_ID: 'analytics_session_id',
    ACTIVATION_STATE: 'analytics_activation_state',
    ANALYTICS_QUEUE: 'analytics_event_queue',
    ERROR_QUEUE: 'analytics_error_queue',
    LAST_REPORT_TIME: 'analytics_last_report_time'
  }
} as const;

const PUBLIC_BUILD_ANALYTICS_CONFIG = readAnalyticsPublicBuildConfig();

export const DEFAULT_ANALYTICS_CONFIG: AnalyticsConfig = {
  enabled: false,
  debugMode: false,
  measurementId: PUBLIC_BUILD_ANALYTICS_CONFIG.measurementId ?? GA4_CONFIG.MEASUREMENT_ID,
  transportMode: PUBLIC_BUILD_ANALYTICS_CONFIG.transportMode ?? 'disabled',
  ...(PUBLIC_BUILD_ANALYTICS_CONFIG.proxyEndpoint
    ? { proxyEndpoint: PUBLIC_BUILD_ANALYTICS_CONFIG.proxyEndpoint }
    : {}),
  reportingInterval: 30000,
  maxErrorsPerSession: 50,
  batchSize: 10
};

export class AnalyticsConfigManager {
  private config: AnalyticsConfig = { ...DEFAULT_ANALYTICS_CONFIG };
  private mutationTail = Promise.resolve();
  private revision = 0;
  private latestRefresh: Promise<void> | undefined;

  constructor(private readonly storage: StorageService) {}

  initialize(): Promise<void> {
    return this.mutate(async () => {
      this.config = await this.readStoredConfig();
      const { CLIENT_ID, SESSION_ID } = GA4_CONFIG.STORAGE_KEYS;
      if (!this.config.clientId) {
        this.config.clientId = createAnalyticsClientId();
        await this.storage.local.set(CLIENT_ID, this.config.clientId);
      }
      if (!this.config.sessionId) {
        this.config.sessionId = createAnalyticsSessionId();
        await this.storage.local.set(SESSION_ID, this.config.sessionId);
      }
    });
  }

  refreshFromStorage(): Promise<void> {
    const revision = ++this.revision;
    const pending = this.mutationTail.then(async () => {
      const snapshot = await this.readStoredConfig();
      if (revision === this.revision) this.config = snapshot;
      else if (this.latestRefresh !== pending) await this.latestRefresh;
      else await this.mutationTail;
    });
    this.latestRefresh = pending;
    return pending;
  }

  private mutate(write: () => Promise<void>): Promise<void> {
    this.revision += 1;
    const pending = this.mutationTail.then(write);
    this.mutationTail = pending.catch(() => undefined);
    return pending;
  }

  private async readStoredConfig(): Promise<AnalyticsConfig> {
    const { CLIENT_ID, CONFIG, SESSION_ID, USER_CONSENT } = GA4_CONFIG.STORAGE_KEYS;
    const stored = await this.storage.local.getMany([CONFIG, USER_CONSENT, CLIENT_ID, SESSION_ID]);
    const storedConfig = stored[CONFIG] as Partial<AnalyticsConfig> | undefined;
    const storedConsent = stored[USER_CONSENT] as UserConsent | undefined;
    const storedClientId = stored[CLIENT_ID];
    const storedSessionId = stored[SESSION_ID];
    const { userConsent: storedConfigConsent, ...storedConfigWithoutConsent } = storedConfig ?? {};
    // Consent is intentionally sourced from the dedicated storage key, not legacy config payloads.
    void storedConfigConsent;
    const debugControlAvailable = isAnalyticsDebugModeControlAvailable();
    const normalizedConfig = normalizeAnalyticsConfig(storedConfigWithoutConsent);
    const clientId =
      typeof storedClientId === 'string' ? storedClientId : normalizedConfig.clientId;
    const sessionId =
      typeof storedSessionId === 'string' ? storedSessionId : normalizedConfig.sessionId;
    const debugMode = storedConsent
      ? resolveAnalyticsDebugMode(
          {
            analytics: storedConsent.analytics,
            errorReporting: storedConsent.errorReporting,
            debugMode: normalizedConfig.debugMode
          },
          debugControlAvailable
        )
      : normalizedConfig.debugMode;

    return {
      ...normalizedConfig,
      debugMode,
      ...(clientId ? { clientId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(storedConsent ? { userConsent: storedConsent } : {}),
      enabled: resolveAnalyticsRuntimeEnabled(storedConsent)
    };
  }

  getConfig(): AnalyticsConfig {
    return {
      ...this.config,
      ...(this.config.userConsent ? { userConsent: { ...this.config.userConsent } } : {})
    };
  }

  updateConfig(updates: Partial<AnalyticsConfig>): Promise<void> {
    return this.mutate(async () => {
      const current = await this.readStoredConfig();
      const next = normalizeAnalyticsConfig({ ...current, ...updates });
      delete next.userConsent;
      await this.storage.local.set(GA4_CONFIG.STORAGE_KEYS.CONFIG, next);
      // Dedicated consent may have changed in another context while this write was pending.
      this.config = await this.readStoredConfig();
    });
  }

  setUserConsent(consent: Omit<UserConsent, 'timestamp' | 'version'>): Promise<void> {
    return this.mutate(async () => {
      await this.storage.local.set(GA4_CONFIG.STORAGE_KEYS.USER_CONSENT, {
        ...consent,
        timestamp: Date.now(),
        version: '1.0'
      });
      this.config = await this.readStoredConfig();
    });
  }

  getUserConsent(): Promise<UserConsent | undefined> {
    const consent = this.config.userConsent;
    return Promise.resolve(consent ? { ...consent } : undefined);
  }

  hasUserConsent(): boolean {
    return resolveAnalyticsRuntimeEnabled(this.config.userConsent);
  }

  hasAnalyticsConsent(): boolean {
    return Boolean(this.config.userConsent?.analytics);
  }

  hasErrorReportingConsent(): boolean {
    return Boolean(this.config.userConsent?.errorReporting);
  }

  getStatus() {
    const clientId = redactAnalyticsIdentity(this.config.clientId);
    const sessionId = redactAnalyticsIdentity(this.config.sessionId);
    return {
      enabled: this.config.enabled,
      hasConsent: this.hasUserConsent(),
      ...(clientId ? { clientId } : {}),
      ...(sessionId ? { sessionId } : {}),
      measurementId: this.config.measurementId,
      debugMode: this.config.debugMode,
      reportingInterval: this.config.reportingInterval,
      maxErrorsPerSession: this.config.maxErrorsPerSession,
      transportMode: this.config.transportMode,
      ...(this.config.proxyEndpoint ? { proxyEndpoint: this.config.proxyEndpoint } : {})
    };
  }

  clearAllData(): Promise<void> {
    return this.mutate(async () => {
      this.config = { ...DEFAULT_ANALYTICS_CONFIG };
      await this.storage.local.remove(Object.values(GA4_CONFIG.STORAGE_KEYS));
    });
  }
}

let configManager: AnalyticsConfigManager | null = null;
let analyticsStorage: StorageService | null = null;

export function configureAnalyticsConfigManager(storage: StorageService): AnalyticsConfigManager {
  analyticsStorage = storage;
  if (!configManager) {
    configManager = new AnalyticsConfigManager(storage);
  }
  return configManager;
}

export function getAnalyticsConfigManager(): AnalyticsConfigManager {
  if (!configManager) {
    if (!analyticsStorage) {
      throw new Error('[Analytics Config] StorageService is not configured.');
    }
    configManager = new AnalyticsConfigManager(analyticsStorage);
  }
  return configManager;
}

export async function initializeAnalyticsConfig(): Promise<AnalyticsConfig> {
  const manager = getAnalyticsConfigManager();
  await manager.initialize();
  return manager.getConfig();
}

export async function refreshAnalyticsConfig(): Promise<AnalyticsConfig> {
  const manager = getAnalyticsConfigManager();
  await manager.refreshFromStorage();
  return manager.getConfig();
}

export function watchAnalyticsConfigStorage(
  onRefresh?: (config: AnalyticsConfig) => void
): () => void {
  if (!analyticsStorage) {
    throw new Error('[Analytics Config] StorageService is not configured.');
  }
  const storage = analyticsStorage;

  let active = true;
  let revision = 0;
  const { CLIENT_ID, CONFIG, SESSION_ID, USER_CONSENT } = GA4_CONFIG.STORAGE_KEYS;
  const unwatch = storage.local.watchAll((changes) => {
    if (
      ![CONFIG, USER_CONSENT, CLIENT_ID, SESSION_ID].some((key) =>
        Object.prototype.hasOwnProperty.call(changes, key)
      )
    )
      return;
    const incoming = ++revision;
    void refreshAnalyticsConfig()
      .then((config) => {
        if (active && incoming === revision) onRefresh?.(config);
      })
      .catch((error) => {
        console.warn('[Analytics Config] Failed to refresh analytics config:', error);
      });
  });
  return () => {
    active = false;
    unwatch();
  };
}

export function shouldReportErrors(): boolean {
  const config = getAnalyticsConfigManager().getConfig();
  return config.enabled && config.userConsent?.errorReporting === true;
}

export async function setAnalyticsConsent(
  analytics: boolean,
  errorReporting: boolean
): Promise<void> {
  await getAnalyticsConfigManager().setUserConsent({ analytics, errorReporting });
}

export function getAnalyticsConfig(): AnalyticsConfig {
  return getAnalyticsConfigManager().getConfig();
}

function normalizeAnalyticsConfig(storedConfig: Partial<AnalyticsConfig>): AnalyticsConfig {
  const debugControlAvailable = isAnalyticsDebugModeControlAvailable();
  const config = normalizeStoredAnalyticsConfig(
    storedConfig,
    DEFAULT_ANALYTICS_CONFIG,
    debugControlAvailable
  );
  // Production routing belongs to the build; development retains diagnostic overrides.
  if (!debugControlAvailable) {
    config.measurementId = DEFAULT_ANALYTICS_CONFIG.measurementId;
    config.transportMode = DEFAULT_ANALYTICS_CONFIG.transportMode;
    delete config.proxyEndpoint;
    if (DEFAULT_ANALYTICS_CONFIG.proxyEndpoint)
      config.proxyEndpoint = DEFAULT_ANALYTICS_CONFIG.proxyEndpoint;
  }
  return config;
}
