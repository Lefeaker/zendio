import { countClipAttachmentReferences } from '@shared/attachments/clipAttachmentReferences';
import type { PlatformServices } from '@platform/types';
import { getService, TOKENS } from '@shared/di';
import {
  AI_CHAT_IMAGE_MAX_BYTES,
  assertAIChatImageAttachment,
  createAIChatImageAttachment
} from '@shared/attachments/aiChatImageBytes';
import type { BinaryClipAttachment } from '@shared/types/clip';

export type NotebookMode = 'reader' | 'video';

function send(message: object) {
  return getService<PlatformServices>(TOKENS.platformServices).messaging.send({
    type: 'ZENDIO_NOTEBOOK_IMAGE',
    ...message
  });
}

export async function storeNotebookImage(file: File, mode: NotebookMode, signal: AbortSignal) {
  if (file.size > AI_CHAT_IMAGE_MAX_BYTES) throw new Error('NOTEBOOK_IMAGE_SIZE');
  const attachment = await createAIChatImageAttachment(
    new Uint8Array(await file.arrayBuffer()),
    file.type,
    signal
  );
  const result = await send({ operation: 'put', mode, id: attachment.id, attachment });
  if (!result || typeof result !== 'object' || !('saved' in result) || result.saved !== true)
    throw new Error('NOTEBOOK_IMAGE_SAVE_FAILED');
  return attachment.id;
}

export async function loadNotebookImage(
  id: string,
  mode: NotebookMode
): Promise<BinaryClipAttachment> {
  const result = await send({ operation: 'get', mode, id });
  assertAIChatImageAttachment(result);
  if (result.id !== id) throw new Error('NOTEBOOK_IMAGE_ID_INVALID');
  return result;
}

export function notebookImageIds(markdown: string) {
  const ids = [
    ...new Set(
      Array.from(
        markdown.matchAll(/aiob-attachment:(ai-image-[a-f0-9]{64})/gu),
        (match) => match[1]!
      )
    )
  ];
  if (!ids.length) return ids;
  const references = countClipAttachmentReferences(markdown, ids);
  return ids.filter((id) => references.has(id));
}

export async function collectNotebookImages(markdown: string, mode: NotebookMode) {
  const attachments: BinaryClipAttachment[] = [];
  for (const id of notebookImageIds(markdown)) attachments.push(await loadNotebookImage(id, mode));
  return attachments;
}
