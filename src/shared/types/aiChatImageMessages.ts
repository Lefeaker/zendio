import { isObjectRecord } from '../guards';

export const FETCH_AI_CHAT_IMAGE = 'FETCH_AI_CHAT_IMAGE';
export interface AIChatImageFetchRequest {
  url: string;
  sourceUrl: string;
  platform: string;
  documentToken?: string;
}

export function isAIChatImageDocumentToken(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function isAIChatImageFetchRequest(value: unknown): value is AIChatImageFetchRequest {
  return (
    isObjectRecord(value) &&
    typeof value.url === 'string' &&
    typeof value.sourceUrl === 'string' &&
    typeof value.platform === 'string' &&
    (value.documentToken === undefined ||
      (typeof value.documentToken === 'string' &&
        isAIChatImageDocumentToken(value.documentToken))) &&
    Object.keys(value).every((key) =>
      ['url', 'sourceUrl', 'platform', 'type', 'documentToken'].includes(key)
    ) &&
    (value.type === undefined || value.type === FETCH_AI_CHAT_IMAGE)
  );
}
