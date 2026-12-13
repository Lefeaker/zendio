import { refreshAnalyticsConfig } from '../shared/errors/analytics/analyticsConfig';
import { updateErrorAnalyticsConfig } from '../shared/errors/analytics';

/** Refresh this context's reporter after the background commits privacy settings. */
export async function applyOnboardingRuntimePrivacy(): Promise<void> {
  const config = await refreshAnalyticsConfig();
  await updateErrorAnalyticsConfig(config.userConsent?.errorReporting === true);
}
