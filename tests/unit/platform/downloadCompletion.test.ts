import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForDownloadCompletion } from '../../../src/platform/downloadCompletion';
import type { DownloadStatus, DownloadsService } from '../../../src/platform/interfaces/downloads';

function rig() {
  let notify = () => {};
  const stop = vi.fn();
  const inspect = vi
    .fn<NonNullable<DownloadsService['inspect']>>()
    .mockResolvedValue({ state: 'in_progress', filename: 'note.md' });
  const cancel = vi.fn<NonNullable<DownloadsService['cancel']>>().mockResolvedValue(undefined);
  const downloads: DownloadsService = {
    download: vi.fn(),
    inspect,
    cancel,
    onChanged: (listener) => {
      notify = listener;
      return stop;
    }
  };
  return { downloads, inspect, cancel, stop, notify: () => notify() };
}

afterEach(() => vi.useRealTimers());

describe('download completion boundary', () => {
  it('observes a change arriving during the initial inspection', async () => {
    const r = rig();
    let release!: (value: DownloadStatus) => void;
    r.inspect
      .mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        })
      )
      .mockResolvedValue({ state: 'complete', filename: '/downloads/note (1).md' });
    const pending = waitForDownloadCompletion(r.downloads, 1);
    await vi.waitFor(() => expect(r.inspect).toHaveBeenCalledOnce());
    r.notify();
    release({ state: 'in_progress', filename: 'note.md' });
    await expect(pending).resolves.toEqual({
      id: 1,
      state: 'complete',
      filename: '/downloads/note (1).md'
    });
    expect(r.stop).toHaveBeenCalledTimes(1);
  });

  it('reads completed downloads even if their terminal event preceded the subscription', async () => {
    const r = rig();
    r.inspect.mockResolvedValue({ state: 'complete', filename: 'note.md' });
    await expect(waitForDownloadCompletion(r.downloads, 2)).resolves.toMatchObject({
      state: 'complete'
    });
    expect(r.stop).toHaveBeenCalledTimes(1);
  });

  it('rechecks the same ID if the last event still returns an in-progress snapshot', async () => {
    vi.useFakeTimers();
    const r = rig();
    const result = vi.fn();
    const pending = waitForDownloadCompletion(r.downloads, 8).then(result);
    await vi.advanceTimersByTimeAsync(0);
    r.notify();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.inspect).toHaveBeenCalledTimes(2);
    expect(result).not.toHaveBeenCalled();

    // The final search result catches up without another event from the browser.
    r.inspect.mockResolvedValue({ state: 'complete', filename: 'note (1).md' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(result).toHaveBeenCalledExactlyOnceWith({
      id: 8,
      state: 'complete',
      filename: 'note (1).md'
    });
    await pending;
    expect(r.inspect).toHaveBeenLastCalledWith(8);
    expect(r.cancel).not.toHaveBeenCalled();
    expect(r.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels its own unfinished ID at the deadline and keeps the result unknown if cancellation fails', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.cancel.mockRejectedValue(new Error('channel closed'));
    const pending = waitForDownloadCompletion(r.downloads, 7);
    const rejected = expect(pending).rejects.toMatchObject({ failureCategory: 'timeout' });
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    // A stalled file gets at most eight fallback reads, besides the initial one.
    expect(r.inspect.mock.calls.length).toBeLessThanOrEqual(9);
    expect(vi.getTimerCount()).toBe(0);
    expect(r.cancel).toHaveBeenCalledExactlyOnceWith(7);
    expect(r.stop).toHaveBeenCalledTimes(1);
  });

  it('still ends at the deadline when the browser inspection never responds', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.inspect.mockReturnValue(new Promise(() => {}));
    const pending = waitForDownloadCompletion(r.downloads, 9);
    const rejected = expect(pending).rejects.toMatchObject({ failureCategory: 'timeout' });
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    expect(r.stop).toHaveBeenCalledTimes(1);
  });

  it('accepts completion immediately before the deadline without cancelling it', async () => {
    vi.useFakeTimers();
    const r = rig();
    const pending = waitForDownloadCompletion(r.downloads, 8);
    await vi.advanceTimersByTimeAsync(0);
    r.inspect.mockResolvedValue({ state: 'complete', filename: 'note.md' });
    r.notify();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(r.inspect).toHaveBeenCalledTimes(2);
    await expect(pending).resolves.toMatchObject({ state: 'complete' });
    expect(r.cancel).not.toHaveBeenCalled();
  });

  const interruptedStates: Array<DownloadStatus['state'] | undefined> = [undefined, 'interrupted'];
  it.each(interruptedStates)('rejects a missing or interrupted download: %s', async (state) => {
    const r = rig();
    r.inspect.mockResolvedValue(state ? { state, filename: 'note.md' } : undefined);
    await expect(waitForDownloadCompletion(r.downloads, 3)).rejects.toThrow('interrupted');
    expect(r.stop).toHaveBeenCalledTimes(1);
  });
});
