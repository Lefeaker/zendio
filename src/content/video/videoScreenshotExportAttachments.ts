import type { ClipAttachment } from '../../shared/types';
import type { VideoTimestampCapture } from './types';
import { serializeVideoScreenshotAttachment } from './videoScreenshotAttachmentSerialization';
import { isValidLegacyAttachmentDataUrl } from '../../shared/attachments/clipAttachmentBinary';
import {
  MAX_CLIP_ATTACHMENT_COUNT,
  MAX_CLIP_ATTACHMENT_ENCODED_LENGTH,
  MAX_CLIP_RESULT_BYTES,
  isClipResultWithinTransportBudget,
  type ClipResultBudgetPayload
} from '../../shared/attachments/clipPayloadBudget';
import { ClipSaveError, createClipSaveFailure } from '../../shared/types/clipResult';

export function assertVideoExportCapacity(allowed: boolean): void {
  if (!allowed)
    throw new ClipSaveError({
      ...createClipSaveFailure('failed', 'validation', 'prepare'),
      code: 'CLIP_EXPORT_CAPACITY_EXCEEDED',
      message: { key: 'saveFailureAttachmentCapacity' }
    });
}
function missingScreenshot(): never {
  throw new ClipSaveError(createClipSaveFailure('failed', 'extraction', 'prepare'));
}

function planAttachment(capture: VideoTimestampCapture): {
  attachment: ClipAttachment;
  additionalBytes: number;
  encodedLength: number;
} {
  const screenshot = capture.screenshot;
  if (!screenshot) return missingScreenshot();
  const metadata = {
    id: screenshot.id,
    fileName: screenshot.fileName,
    mimeType: screenshot.mimeType
  };
  let byteLength: number | undefined;
  try {
    byteLength = screenshot.content?.blob.size;
  } catch {
    /* Wrapped Blobs may still have a usable legacy representation. */
  }
  if (byteLength !== undefined && Number.isSafeInteger(byteLength) && byteLength > 0) {
    const encodedLength = 4 * Math.ceil(byteLength / 3);
    assertVideoExportCapacity(encodedLength <= MAX_CLIP_ATTACHMENT_ENCODED_LENGTH);
    return {
      attachment: { ...metadata, content: { encoding: 'base64', data: '', byteLength } },
      additionalBytes: encodedLength,
      encodedLength
    };
  }
  const dataUrl = screenshot.dataUrl;
  if (typeof dataUrl !== 'string') return missingScreenshot();
  assertVideoExportCapacity(dataUrl.length <= MAX_CLIP_ATTACHMENT_ENCODED_LENGTH);
  if (!isValidLegacyAttachmentDataUrl(dataUrl, screenshot.mimeType)) return missingScreenshot();
  return {
    attachment: { ...metadata, dataUrl },
    additionalBytes: 0,
    encodedLength: dataUrl.length
  };
}

export async function serializeVideoScreenshotAttachments(
  captures: readonly VideoTimestampCapture[],
  payload: ClipResultBudgetPayload,
  images: readonly ClipAttachment[] = []
): Promise<ClipAttachment[]> {
  assertVideoExportCapacity(captures.length + images.length <= MAX_CLIP_ATTACHMENT_COUNT);
  const planned = captures.map(planAttachment);
  assertVideoExportCapacity(
    planned.reduce((sum, item) => sum + item.encodedLength, 0) <= MAX_CLIP_RESULT_BYTES
  );
  const withAttachments = (attachments: ClipAttachment[]): ClipResultBudgetPayload => ({
    ...payload,
    meta: { ...payload.meta, attachments: [...attachments, ...images] }
  });
  assertVideoExportCapacity(
    isClipResultWithinTransportBudget(
      withAttachments(planned.map((item) => item.attachment)),
      planned.reduce((sum, item) => sum + item.additionalBytes, 0)
    )
  );
  const attachments: ClipAttachment[] = [];
  // One active encoding bounds temporary buffers and stops reads after the first failure.
  for (const capture of captures) {
    if (!capture.screenshot) return missingScreenshot();
    const attachment = await serializeVideoScreenshotAttachment(capture.screenshot);
    if (!attachment) return missingScreenshot();
    const encodedLength =
      'content' in attachment ? attachment.content.data.length : attachment.dataUrl.length;
    assertVideoExportCapacity(encodedLength <= MAX_CLIP_ATTACHMENT_ENCODED_LENGTH);
    attachments.push(attachment);
  }
  assertVideoExportCapacity(isClipResultWithinTransportBudget(withAttachments(attachments)));
  return [...attachments, ...images];
}
