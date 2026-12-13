import type { ActiveRequest } from '../utils/requestDeadline';

/** Compare raw bytes without buffering the remote body or trusting its Content-Length. */
export async function matchesAttachmentContent(
  expected: Blob,
  actual: ReadableStream<Uint8Array> | null,
  request: ActiveRequest
): Promise<boolean> {
  request.check();
  if (!actual) return expected.size === 0;
  const source = expected.stream().getReader();
  const target = actual.getReader();
  const cancel = () => {
    void source.cancel().catch(() => undefined);
    void target.cancel().catch(() => undefined);
  };
  request.signal.addEventListener('abort', cancel, { once: true });
  let chunk: Uint8Array = new Uint8Array();
  let offset = 0;
  let total = 0;
  try {
    for (;;) {
      request.check();
      const next = await target.read();
      request.check();
      if (next.done) return total === expected.size;
      if (next.value.byteLength > expected.size - total) return false;
      let cursor = 0;
      while (cursor < next.value.length) {
        if (offset === chunk.length) {
          const part = await source.read();
          request.check();
          if (part.done) return false;
          chunk = part.value;
          offset = 0;
        }
        const length = Math.min(chunk.length - offset, next.value.length - cursor);
        for (let index = 0; index < length; index++) {
          if (chunk[offset + index] !== next.value[cursor + index]) return false;
        }
        offset += length;
        cursor += length;
      }
      total += next.value.length;
    }
  } finally {
    request.signal.removeEventListener('abort', cancel);
    cancel();
    source.releaseLock();
    target.releaseLock();
  }
}
