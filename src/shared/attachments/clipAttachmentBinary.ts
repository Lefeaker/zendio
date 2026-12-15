import { isObjectRecord } from '../guards';

export interface SerializedClipAttachmentBinaryContent {
  encoding: 'base64';
  data: string;
  byteLength: number;
}

export type SerializedClipAttachmentContent =
  | { kind: 'legacyDataUrl'; dataUrl: string }
  | { kind: 'base64'; binary: SerializedClipAttachmentBinaryContent };

const LEGACY_DATA_URL_PATTERN = /^data:([^;,]+);base64,([\s\S]+)$/u;

/** Match atob's padded/unpadded alphabet without allocating decoded bytes or Blobs. */
function decodedBase64ByteLength(data: string): number | null {
  const compact = data.replace(/[\t\n\f\r ]/gu, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(compact)) return null;
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  const contentLength = compact.length - padding;
  if (contentLength % 4 === 1 || (padding > 0 && compact.length % 4 !== 0)) return null;
  return Math.floor((contentLength * 3) / 4);
}

export function isValidSerializedClipAttachmentBinaryContent(
  value: SerializedClipAttachmentBinaryContent
): boolean {
  return decodedBase64ByteLength(value.data) === value.byteLength;
}

export function isValidLegacyAttachmentDataUrl(dataUrl: string, mimeType: string): boolean {
  const match = LEGACY_DATA_URL_PATTERN.exec(dataUrl);
  return Boolean(match && match[1] === mimeType && decodedBase64ByteLength(match[2]) !== null);
}

export function isSerializedClipAttachmentBinaryContent(
  value: unknown
): value is SerializedClipAttachmentBinaryContent {
  if (!isObjectRecord(value)) {
    return false;
  }

  const { encoding, data, byteLength } = value;

  return (
    encoding === 'base64' &&
    typeof data === 'string' &&
    typeof byteLength === 'number' &&
    Number.isInteger(byteLength) &&
    byteLength >= 0
  );
}

export function isLegacyDataUrlForMimeType(value: unknown, mimeType: string): value is string {
  return typeof value === 'string' && value.startsWith(`data:${mimeType};base64,`);
}

const BASE64_CHUNK_SIZE = 0x8000;

export function encodeBytesToBase64(bytes: Uint8Array): string {
  const view: Uint8Array & { toBase64?: () => string } = bytes;
  if (typeof view.toBase64 === 'function') return view.toBase64();
  if (typeof globalThis.btoa !== 'function') {
    throw new Error('Base64 encoding is unavailable in this runtime.');
  }

  const binaryChunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    binaryChunks.push(String.fromCharCode(...chunk));
  }

  return globalThis.btoa(binaryChunks.join(''));
}

export async function serializeBlobAttachmentContent(
  blob: Blob
): Promise<SerializedClipAttachmentBinaryContent> {
  return serializeAttachmentBytes(new Uint8Array(await blob.arrayBuffer()));
}
export function serializeAttachmentBytes(bytes: Uint8Array): SerializedClipAttachmentBinaryContent {
  return {
    encoding: 'base64',
    data: encodeBytesToBase64(bytes),
    byteLength: bytes.byteLength
  };
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  if (typeof globalThis.atob !== 'function') {
    throw new Error('Base64 decoding is unavailable in this runtime.');
  }

  let binary: string;
  try {
    binary = globalThis.atob(base64);
  } catch {
    throw new Error('Invalid base64 attachment content.');
  }

  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function copyBytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

export function serializedAttachmentContentToBlob(
  content: SerializedClipAttachmentContent,
  mimeType: string
): Blob {
  if (content.kind === 'legacyDataUrl') {
    if (!isLegacyDataUrlForMimeType(content.dataUrl, mimeType)) {
      throw new Error('Invalid attachment data URL.');
    }
    const match = LEGACY_DATA_URL_PATTERN.exec(content.dataUrl);
    if (!match) {
      throw new Error('Invalid attachment data URL.');
    }
    const [, dataUrlMimeType, base64] = match;
    return new Blob([copyBytesToArrayBuffer(decodeBase64ToBytes(base64))], {
      type: dataUrlMimeType || mimeType
    });
  }

  const bytes = decodeBase64ToBytes(content.binary.data);
  if (bytes.byteLength !== content.binary.byteLength) {
    throw new Error('Attachment byteLength does not match decoded content.');
  }
  return new Blob([copyBytesToArrayBuffer(bytes)], { type: mimeType });
}
