/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContentRuntimeState } from '../../../src/content/runtime/contentRuntimeState';
import { DEFAULT_OPTIONS } from '../../../src/shared/config';
import type { CompleteOptions } from '../../../src/shared/types/options';
import type { IOptionsRepository } from '../../../src/shared/repositories/IOptionsRepository';

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error('Not initialized');
  };
  let reject: (error: Error) => void = () => {
    throw new Error('Not initialized');
  };
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const disabled: CompleteOptions = {
  ...DEFAULT_OPTIONS,
  fragmentClipper: { ...DEFAULT_OPTIONS.fragmentClipper, selectionTriggerMode: 'disabled' }
};
const enabled: CompleteOptions = {
  ...DEFAULT_OPTIONS,
  fragmentClipper: { ...DEFAULT_OPTIONS.fragmentClipper, selectionTriggerMode: 'direct' }
};
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
});
function fixture(initial?: CompleteOptions) {
  const pending = deferred<CompleteOptions>();
  const listeners: Array<(options: CompleteOptions) => void> = [];
  const off = vi.fn();
  const get = vi.fn<IOptionsRepository['get']>().mockReturnValue(pending.promise);
  const state = createContentRuntimeState({
    window,
    optionsRepository: {
      get,
      patch: () => Promise.resolve(disabled),
      replace: () => Promise.resolve(disabled),
      onChange: (callback) => {
        listeners.push(callback);
        if (initial) callback(initial);
        return off;
      }
    }
  });
  cleanup.push(() => state.stopOptionsLifecycle());
  return { state, pending, get, listeners, off };
}
async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('content configuration ordering', () => {
  it('preserves the newer explicit refresh when an older read finishes last', async () => {
    const f = fixture();
    const first = f.state.refreshFragmentConfig();
    f.get.mockResolvedValueOnce(disabled);
    await f.state.refreshFragmentConfig();
    f.pending.resolve(enabled);
    await first;
    expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
  });

  it.each(['resolve', 'reject'])(
    'keeps a subscriber snapshot when initial read later %s',
    async (outcome) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const f = fixture();
      f.state.startOptionsLifecycle();
      f.listeners[0]?.(disabled);
      expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
      expect(f.get).toHaveBeenCalledOnce();
      if (outcome === 'resolve') f.pending.resolve(enabled);
      else f.pending.reject(new Error('old read failed'));
      await settle();
      expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
      expect(f.get).toHaveBeenCalledOnce();
    }
  );

  it('uses a synchronous subscription snapshot without a redundant preload', async () => {
    const f = fixture(disabled);
    f.state.startOptionsLifecycle();
    f.pending.resolve(enabled);
    await settle();
    expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
    expect(f.get).not.toHaveBeenCalled();
  });

  it('ignores pending reads and queued callbacks after lifecycle disposal', async () => {
    const f = fixture();
    f.state.startOptionsLifecycle();
    const before = f.state.getFragmentClipperConfig();
    f.state.stopOptionsLifecycle();
    f.listeners[0]?.(disabled);
    f.pending.resolve(enabled);
    await settle();
    expect(f.state.getFragmentClipperConfig()).toBe(before);
    expect(f.off).toHaveBeenCalledOnce();
  });

  it('is idempotent and refreshes once on BFCache resume', async () => {
    const f = fixture();
    f.state.startOptionsLifecycle();
    f.state.startOptionsLifecycle();
    expect(f.listeners).toHaveLength(1);
    expect(f.get).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('pagehide'));
    f.get.mockResolvedValueOnce(disabled);
    window.dispatchEvent(new Event('pageshow'));
    await settle();
    f.listeners[0]?.(enabled);
    f.pending.resolve(enabled);
    await settle();
    expect(f.listeners).toHaveLength(2);
    expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
  });
});
