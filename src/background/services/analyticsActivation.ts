import type { StorageAreaService } from '../../platform/interfaces/storage';
import { GA4_CONFIG } from '../../shared/errors/analytics/analyticsConfig';
import type {
  ActivationMilestone,
  ActiveDayBucket,
  UsageEventParamMap
} from '../../shared/types/analytics';

type ActivationTrackerFlag = ActivationMilestone | 'extension_installed';

interface ActivationTrackerState {
  clientId: string;
  firstConsentedActiveUtcDate?: string;
  lastEmittedActiveUtcDate?: string;
  emittedFlags?: Partial<Record<ActivationTrackerFlag, true>>;
}

let activationStorage: Pick<StorageAreaService, 'get' | 'set' | 'remove'> | null = null;
let activationGeneration = 0;
let activationWriteTail = Promise.resolve();

export function configureActivationAnalyticsStorage(
  storage: Pick<StorageAreaService, 'get' | 'set' | 'remove'>
): void {
  activationStorage = storage;
}

export function invalidatePendingAnalyticsActivation(): Promise<void> {
  activationGeneration += 1;
  return activationWriteTail;
}

export async function reconcileActivationAnalyticsIdentity(
  clientId?: string | null
): Promise<void> {
  if (!activationStorage) return;

  const stored = await readPersistedActivationState();
  if (!stored) {
    return;
  }

  if (!clientId || stored.clientId !== clientId) {
    await activationStorage.remove(buildActivationStorageKey());
  }
}

export async function trackExtensionInstalledIfNeeded(input: {
  clientId: string;
  trackEvent: () => Promise<boolean>;
}): Promise<void> {
  await trackFlagIfNeeded({
    clientId: input.clientId,
    flag: 'extension_installed',
    trackEvent: input.trackEvent
  });
}

export async function trackActivationMilestoneIfNeeded(input: {
  clientId: string;
  milestone: ActivationMilestone;
  trackEvent: () => Promise<boolean>;
}): Promise<void> {
  await trackFlagIfNeeded({
    clientId: input.clientId,
    flag: input.milestone,
    trackEvent: input.trackEvent
  });
}

export async function trackActivationActiveDayIfNeeded(input: {
  clientId: string;
  now?: () => Date;
  trackEvent: (params: UsageEventParamMap['extension_active_day']) => Promise<boolean>;
}): Promise<void> {
  if (!activationStorage) return;

  const generation = activationGeneration;
  const now = input.now ?? (() => new Date());
  const state = await readActivationState(input.clientId);
  const currentUtcDate = toUtcDateString(now());
  if (state.lastEmittedActiveUtcDate === currentUtcDate) {
    return;
  }

  const firstConsentedActiveUtcDate = state.firstConsentedActiveUtcDate ?? currentUtcDate;
  const tracked = await safelyTrackEvent(() =>
    input.trackEvent({
      day_index_bucket: toActiveDayBucket(diffUtcDays(firstConsentedActiveUtcDate, currentUtcDate))
    })
  );
  if (!tracked) return;

  await writeActivationState(generation, input.clientId, {
    ...state,
    firstConsentedActiveUtcDate,
    lastEmittedActiveUtcDate: currentUtcDate
  });
}

async function trackFlagIfNeeded(input: {
  clientId: string;
  flag: ActivationTrackerFlag;
  trackEvent: () => Promise<boolean>;
}): Promise<void> {
  if (!activationStorage) return;

  const generation = activationGeneration;
  const state = await readActivationState(input.clientId);
  if (state.emittedFlags?.[input.flag]) {
    return;
  }

  const tracked = await safelyTrackEvent(input.trackEvent);
  if (!tracked) return;

  await writeActivationState(generation, input.clientId, {
    ...state,
    emittedFlags: {
      ...(state.emittedFlags ?? {}),
      [input.flag]: true
    }
  });
}

async function safelyTrackEvent(trackEvent: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await trackEvent()) === true;
  } catch {
    return false;
  }
}

async function readActivationState(clientId: string): Promise<ActivationTrackerState> {
  const stored = await readPersistedActivationState();
  if (!stored) {
    return { clientId };
  }

  if (stored.clientId !== clientId) {
    await activationStorage?.remove(buildActivationStorageKey());
    return { clientId };
  }

  return normalizeActivationState(clientId, stored);
}

function writeActivationState(
  generation: number,
  clientId: string,
  state: ActivationTrackerState
): Promise<void> {
  const write = activationWriteTail.then(async () => {
    if (generation !== activationGeneration || !activationStorage) return;
    await activationStorage.set(buildActivationStorageKey(), { ...state, clientId });
  });
  activationWriteTail = write.catch(() => undefined);
  return write;
}

async function readPersistedActivationState(): Promise<ActivationTrackerState | null> {
  if (!activationStorage) {
    return null;
  }

  const stored = await activationStorage.get<ActivationTrackerState>(buildActivationStorageKey());
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }

  const clientId = normalizeClientId(stored.clientId);
  if (!clientId) {
    await activationStorage.remove(buildActivationStorageKey());
    return null;
  }

  return normalizeActivationState(clientId, stored);
}

function buildActivationStorageKey(): string {
  return GA4_CONFIG.STORAGE_KEYS.ACTIVATION_STATE;
}

function normalizeActivationState(
  clientId: string,
  stored: ActivationTrackerState
): ActivationTrackerState {
  const state: ActivationTrackerState = { clientId };
  const firstConsentedActiveUtcDate = normalizeUtcDate(stored.firstConsentedActiveUtcDate);
  if (firstConsentedActiveUtcDate) {
    state.firstConsentedActiveUtcDate = firstConsentedActiveUtcDate;
  }

  const lastEmittedActiveUtcDate = normalizeUtcDate(stored.lastEmittedActiveUtcDate);
  if (lastEmittedActiveUtcDate) {
    state.lastEmittedActiveUtcDate = lastEmittedActiveUtcDate;
  }

  const emittedFlags = normalizeEmittedFlags(stored.emittedFlags);
  if (emittedFlags) {
    state.emittedFlags = emittedFlags;
  }

  return state;
}

function normalizeUtcDate(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

function normalizeClientId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function normalizeEmittedFlags(
  value: unknown
): Partial<Record<ActivationTrackerFlag, true>> | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }

  const emittedFlags = Object.entries(value).reduce<Partial<Record<ActivationTrackerFlag, true>>>(
    (result, [key, flagValue]) => {
      if (flagValue === true) {
        result[key as ActivationTrackerFlag] = true;
      }
      return result;
    },
    {}
  );

  return Object.keys(emittedFlags).length > 0 ? emittedFlags : undefined;
}

function toUtcDateString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function diffUtcDays(firstUtcDate: string, currentUtcDate: string): number {
  const [firstYear, firstMonth, firstDay] = firstUtcDate.split('-').map(Number);
  const [currentYear, currentMonth, currentDay] = currentUtcDate.split('-').map(Number);
  const firstTimestamp = Date.UTC(firstYear, firstMonth - 1, firstDay);
  const currentTimestamp = Date.UTC(currentYear, currentMonth - 1, currentDay);
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  return Math.max(0, Math.floor((currentTimestamp - firstTimestamp) / millisecondsPerDay));
}

function toActiveDayBucket(dayIndex: number): ActiveDayBucket {
  if (dayIndex <= 0) {
    return 'day_0';
  }
  if (dayIndex === 1) {
    return 'day_1';
  }
  if (dayIndex <= 6) {
    return 'day_2_to_6';
  }
  if (dayIndex <= 29) {
    return 'day_7_to_29';
  }
  return 'day_30_plus';
}
