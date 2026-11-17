// Chromium messaging caps JSON at 64 MiB; reserve 4 MiB for transport overhead.
export const MAX_CLIP_RESULT_BYTES = 60 * 1024 * 1024;

export const MAX_CLIP_ATTACHMENT_COUNT = 50;
export const MAX_CLIP_ATTACHMENT_ENCODED_LENGTH = 20 * 1024 * 1024;

export interface ClipResultBudgetPayload {
  markdown: string;
  title?: string | undefined;
  type?: string | undefined;
  meta?: object | undefined;
}

export function isClipResultWithinTransportBudget(
  payload: ClipResultBudgetPayload,
  additionalBytes = 0
): boolean {
  return isMessageWithinTransportBudget({ type: 'CLIP_RESULT', payload }, additionalBytes);
}

/** Count UTF-8 bytes, including planned Base64 bytes not yet materialized. */
export function isMessageWithinTransportBudget(message: object, additionalBytes = 0): boolean {
  if (
    !Number.isSafeInteger(additionalBytes) ||
    additionalBytes < 0 ||
    additionalBytes > MAX_CLIP_RESULT_BYTES
  )
    return false;
  const json = JSON.stringify(message);
  if (json.length + additionalBytes > MAX_CLIP_RESULT_BYTES) return false;
  let bytes = additionalBytes;
  for (let index = 0; index < json.length; index++) {
    const code = json.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      json.charCodeAt(index + 1) >= 0xdc00 &&
      json.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index++;
    } else bytes += 3;
    if (bytes > MAX_CLIP_RESULT_BYTES) return false;
  }
  return true;
}
