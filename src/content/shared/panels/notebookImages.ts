import {
  MAX_CLIP_ATTACHMENT_COUNT,
  MAX_CLIP_RESULT_BYTES
} from '@shared/attachments/clipPayloadBudget';
import { ClipSaveError, createClipSaveFailure } from '@shared/types/clipResult';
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

function overCapacity(): never {
  throw new ClipSaveError({
    ...createClipSaveFailure('failed', 'validation', 'prepare'),
    code: 'CLIP_EXPORT_CAPACITY_EXCEEDED',
    message: { key: 'saveFailureAttachmentCapacity' }
  });
}

export async function collectNotebookImages(markdown: string, mode: NotebookMode, reserved = 0) {
  const attachments: BinaryClipAttachment[] = [];
  const ids = notebookImageIds(markdown);
  if (reserved + ids.length > MAX_CLIP_ATTACHMENT_COUNT) overCapacity();
  let bytes = new TextEncoder().encode(markdown).byteLength;
  for (const id of ids) {
    const image = await loadNotebookImage(id, mode);
    bytes += image.content.data.length;
    if (bytes > MAX_CLIP_RESULT_BYTES) overCapacity();
    attachments.push(image);
  }
  return attachments;
}
