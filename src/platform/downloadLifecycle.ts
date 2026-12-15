import { withRequestDeadline, type RequestDeadlineOptions } from '../shared/utils/requestDeadline';
import { DOWNLOAD_TIMEOUT_MS, waitForDownloadCompletion } from './downloadCompletion';
import type { DownloadTextFileOptions, DownloadsService } from './interfaces/downloads';
import { serializeBlobAttachmentContent } from '../shared/attachments/clipAttachmentBinary';

function createDownloadUrl(content: string, mimeType: string): { url: string; revoke(): void } {
  if (typeof Blob !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    return {
      url,
      revoke: () => URL.revokeObjectURL(url)
    };
  }

  return {
    url: `data:${mimeType},${encodeURIComponent(content)}`,
    revoke: () => undefined
  };
}

async function createBlobDownloadUrl(
  blob: Blob,
  mimeType: string
): Promise<{ url: string; revoke(): void }> {
  if (typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    return {
      url,
      revoke: () => URL.revokeObjectURL(url)
    };
  }

  const serialized = await serializeBlobAttachmentContent(blob);
  return {
    url: `data:${mimeType};base64,${serialized.data}`,
    revoke: () => undefined
  };
}

async function createDownloadResource(
  options: DownloadTextFileOptions
): Promise<{ url: string; revoke(): void }> {
  if (options.url !== undefined) {
    return { url: options.url, revoke: () => undefined };
  }
  if (options.blob !== undefined) {
    return createBlobDownloadUrl(
      options.blob,
      (options.mimeType ?? options.blob.type) || 'application/octet-stream'
    );
  }
  return createDownloadUrl(options.content ?? '', options.mimeType ?? 'text/plain;charset=utf-8');
}

export async function runDownload(
  service: DownloadsService,
  options: DownloadTextFileOptions,
  requestOptions: RequestDeadlineOptions,
  start: (options: {
    url: string;
    filename: string;
    saveAs: false;
    conflictAction: 'uniquify';
  }) => Promise<number | string | undefined>
) {
  return withRequestDeadline(DOWNLOAD_TIMEOUT_MS, requestOptions, async (request) => {
    const resource = await createDownloadResource(options);
    let revoked = false;
    const revoke = () => {
      if (revoked) return;
      revoked = true;
      resource.revoke();
    };
    request.signal.addEventListener('abort', revoke, { once: true });
    try {
      request.check();
      const id = await start({
        url: resource.url,
        filename: options.filename,
        saveAs: false,
        conflictAction: 'uniquify'
      });
      try {
        request.check();
      } catch (error) {
        // Native creation can return its own ID after the request already ended.
        if (id !== undefined) void service.cancel?.(id).catch(() => undefined);
        throw error;
      }
      return await waitForDownloadCompletion(service, id, request);
    } finally {
      request.signal.removeEventListener('abort', revoke);
      revoke();
    }
  });
}
