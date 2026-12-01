import type { IOptionsRepository, IMessagingRepository, Message } from '@shared/repositories';
import type { PrivacyPreferencesOptions } from '@shared/types/options';
import {
  createOptionsMutationRequest,
  isOptionsMutationResponse,
  OptionsMutationError
} from '@shared/types/optionsMutationMessages';

export async function persistPrivacyConsentAction(
  field: keyof PrivacyPreferencesOptions,
  value: boolean,
  { optionsRepository }: { optionsRepository: Pick<IOptionsRepository, 'patch'> }
): Promise<PrivacyPreferencesOptions> {
  return (await optionsRepository.patch({ path: ['privacyPreferences', field], value }))
    .privacyPreferences;
}

export async function clearAnalyticsDataAction(
  messaging: Pick<IMessagingRepository, 'send'>
): Promise<PrivacyPreferencesOptions> {
  const id = `clear-analytics-${crypto.randomUUID()}`;
  const request: Message = { ...createOptionsMutationRequest(id, { kind: 'clearAnalyticsData' }) };
  const response = await messaging.send<Parameters<typeof isOptionsMutationResponse>[0]>(request);
  if (!isOptionsMutationResponse(response) || response.requestId !== id)
    throw new OptionsMutationError('INVALID_OPTIONS_MUTATION');
  if (!response.success) throw new OptionsMutationError(response.errorCode);
  return response.result.snapshot.privacyPreferences;
}
