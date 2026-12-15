import type { RequestDeadlineOptions } from '../../shared/utils/requestDeadline';
import type { DownloadTextFileOptions, DownloadsService } from '../interfaces/downloads';
import { runDownload } from '../downloadLifecycle';
declare const browser: {
  downloads?: {
    cancel(id: number): Promise<void>;
    search(query: { id: number }): Promise<chrome.downloads.DownloadItem[]>;
    show(id: number): Promise<void>;
    onChanged: typeof chrome.downloads.onChanged;
    download(options: {
      url: string;
      filename: string;
      saveAs?: boolean;
      conflictAction?: 'uniquify' | 'overwrite' | 'prompt';
    }): Promise<number | string | undefined>;
  };
};

export const firefoxDownloadsService: DownloadsService = {
  async cancel(id) {
    await browser.downloads?.cancel(Number(id));
  },
  async inspect(id) {
    const items = await browser.downloads?.search({ id: Number(id) });
    const item = items?.[0];
    return item
      ? {
          state: item.state,
          filename: item.filename,
          ...(typeof item.exists === 'boolean' ? { exists: item.exists } : {})
        }
      : undefined;
  },
  onChanged(listener) {
    browser.downloads?.onChanged.addListener(listener);
    return () => browser.downloads?.onChanged.removeListener(listener);
  },
  async show(id) {
    if (!browser.downloads?.show) throw new Error('browser.downloads.show is not available.');
    await browser.downloads.show(Number(id));
  },
  async download(options: DownloadTextFileOptions, requestOptions: RequestDeadlineOptions = {}) {
    const nativeDownloads = browser.downloads;
    if (!nativeDownloads?.download) {
      throw new Error('browser.downloads.download is not available.');
    }

    return runDownload(firefoxDownloadsService, options, requestOptions, (input) =>
      nativeDownloads.download(input)
    );
  }
};
