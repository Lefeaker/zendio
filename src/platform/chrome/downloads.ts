import type { RequestDeadlineOptions } from '../../shared/utils/requestDeadline';
import type { DownloadTextFileOptions, DownloadsService } from '../interfaces/downloads';
import { runDownload } from '../downloadLifecycle';
export const chromeDownloadsService: DownloadsService = {
  async cancel(id) {
    await chrome.downloads?.cancel(Number(id));
  },
  async inspect(id) {
    const items = await chrome.downloads?.search({ id: Number(id) });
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
    chrome.downloads?.onChanged.addListener(listener);
    return () => chrome.downloads?.onChanged.removeListener(listener);
  },
  async show(id) {
    if (!chrome.downloads?.show) throw new Error('chrome.downloads.show is not available.');
    const [item] = await chrome.downloads.search({ id: Number(id) });
    if (!item || item.state !== 'complete' || item.exists === false)
      throw new Error('Saved download is no longer available.');
    // Chrome show() has no completion callback; this only requests the system file manager.
    chrome.downloads.show(Number(id));
  },
  async download(options: DownloadTextFileOptions, requestOptions: RequestDeadlineOptions = {}) {
    if (!chrome?.downloads?.download) {
      throw new Error('chrome.downloads.download is not available.');
    }

    return runDownload(chromeDownloadsService, options, requestOptions, (input) =>
      chrome.downloads.download(input)
    );
  }
};
