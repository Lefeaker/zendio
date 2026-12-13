import { isAIChatImageDocumentToken } from '../types/aiChatImageMessages';

export const AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY = '__zendioAIChatImageDocumentToken';

/** Lives only in this extension's isolated document realm, never in the page DOM. */
export function getAIChatImageDocumentToken(): string {
  const existing = Object.getOwnPropertyDescriptor(globalThis, AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY);
  if (typeof existing?.value === 'string' && isAIChatImageDocumentToken(existing.value))
    return existing.value;
  const token = crypto.randomUUID();
  Object.defineProperty(globalThis, AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY, { value: token });
  return token;
}
