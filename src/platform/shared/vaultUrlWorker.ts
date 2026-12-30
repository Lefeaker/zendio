import type { UrlBatch } from '../../shared/vaultRouting';
import { isObjectRecord } from '../../shared/guards/object';

export const OFFSCREEN_ROUTING = 'ZENDIO_OFFSCREEN_URL_MATCH';
export function isUrlBatch(value: object): value is UrlBatch {
  if (
    !isObjectRecord(value) ||
    typeof value.url !== 'string' ||
    value.url.length > 65536 ||
    !Array.isArray(value.patterns) ||
    !value.patterns.length ||
    value.patterns.length > 1024
  )
    return false;
  let units = 0;
  for (const pattern of value.patterns) {
    if (typeof pattern !== 'string' || !pattern || pattern.length > 4096) return false;
    units += pattern.length + value.url.length;
    if (units > 4 * 1024 * 1024) return false;
  }
  return true;
}

let active = 0;
export async function runUrlWorker(script: string, batch: UrlBatch): Promise<number> {
  if (active >= 4 || !isUrlBatch(batch)) throw new Error('ROUTING_WORKER_BUSY');
  const worker = new Worker(script);
  active++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<number>((resolve, reject) => {
      const fail = () => reject(new Error('ROUTING_WORKER_FAILED'));
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = (event: MessageEvent<number>) => {
        if (!Number.isInteger(event.data) || event.data < -1 || event.data >= batch.patterns.length)
          fail();
        else resolve(event.data);
      };
      timer = setTimeout(fail, 750);
      worker.postMessage({ url: batch.url, patterns: batch.patterns });
    });
  } finally {
    clearTimeout(timer);
    active--;
    worker.terminate();
  }
}
