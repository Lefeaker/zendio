import type { MessageSenderInfo } from '../../platform/interfaces/messaging';
import type { ScriptingService } from '../../platform/interfaces/scripting';
import { AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY } from '../../shared/attachments/aiChatImageDocument';
import { isObjectRecord } from '../../shared/guards';
import { isAIChatImageDocumentToken } from '../../shared/types/aiChatImageMessages';
import type { AIChatImageSourceDocument } from '../application/aiChatImageFetch';

export async function resolveAIChatImageSourceDocument(
  scripting: ScriptingService | undefined,
  owner: MessageSenderInfo
): Promise<AIChatImageSourceDocument | undefined> {
  if (owner.tabId === undefined || owner.frameId === undefined || !scripting) return undefined;
  const results = await scripting.executeScript({
    target: {
      tabId: owner.tabId,
      ...(owner.documentId ? { documentIds: [owner.documentId] } : { frameIds: [owner.frameId] })
    },
    world: 'ISOLATED',
    // Serialized into the extension isolated world; no module closure dependencies.
    func: (tokenKey) => {
      const descriptor =
        typeof tokenKey === 'string'
          ? Object.getOwnPropertyDescriptor(globalThis, tokenKey)
          : undefined;
      return {
        url: location.href,
        ...(typeof descriptor?.value === 'string' ? { documentToken: descriptor.value } : {})
      };
    },
    args: [AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY]
  });
  const result = results?.find(
    (item) =>
      item.frameId === owner.frameId && (!owner.documentId || item.documentId === owner.documentId)
  );
  const snapshot = result?.result;
  if (!result || !isObjectRecord(snapshot) || typeof snapshot.url !== 'string') return undefined;
  return {
    tabId: owner.tabId,
    frameId: result.frameId,
    ...(result.documentId ? { documentId: result.documentId } : {}),
    ...(typeof snapshot.documentToken === 'string' &&
    isAIChatImageDocumentToken(snapshot.documentToken)
      ? { documentToken: snapshot.documentToken }
      : {}),
    url: snapshot.url
  };
}
