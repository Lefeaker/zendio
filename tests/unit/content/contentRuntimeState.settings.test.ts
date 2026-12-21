/* @vitest-environment jsdom */
import { observePageTransitions } from '../../utils/pageTransition';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContentRuntimeState } from '../../../src/content/runtime/contentRuntimeState';
import { ChromeOptionsRepository } from '../../../src/infrastructure/repositories/ChromeOptionsRepository';
import { OptionsMutationClient } from '../../../src/infrastructure/repositories/OptionsMutationClient';
import { createTestPlatformHarness } from '../../utils/platformTestHarness';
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
  it('still applies live configuration after a script dispatches pagehide without pageshow', () => {
    const f = fixture(enabled);
    f.state.startOptionsLifecycle();
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    f.listeners[0]?.(disabled);
    expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
    expect(f.off).not.toHaveBeenCalled();
  });
  it('reads one production Options snapshot at startup and one at BFCache resume', async () => {
    const native = observePageTransitions();
    const harness = createTestPlatformHarness();
    const raw = new ChromeOptionsRepository(harness.storage);
    const optionsRepository = new OptionsMutationClient(raw, harness.messaging);
    const read = vi.spyOn(raw, 'readDecoded');
    const state = createContentRuntimeState({ window, optionsRepository });
    cleanup.push(() => state.stopOptionsLifecycle());

    state.startOptionsLifecycle();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    native('pagehide', true);
    native('pageshow', true);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });
  it('keeps ordinary configuration active after a persisted transition in the content entry', async () => {
    const native = observePageTransitions();
    const harness = createTestPlatformHarness();
    harness.configure();
    harness.runtime.sendMessage = harness.messaging.send.bind(harness.messaging);
    harness.messaging.setHandler(() =>
      Promise.resolve({ outcome: 'none', invalidRemovedCount: 0 })
    );
    const read = vi.spyOn(ChromeOptionsRepository.prototype, 'readDecoded');
    try {
      await import('@content/index');
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));

      native('pagehide', true);
      native('pageshow', true);
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    } finally {
      native('pagehide', false);
    }
  });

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
      const refresh = f.state.refreshFragmentConfig();
      f.listeners[0]?.(disabled);
      expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
      expect(f.get).toHaveBeenCalledOnce();
      if (outcome === 'resolve') f.pending.resolve(enabled);
      else f.pending.reject(new Error('old read failed'));
      await refresh;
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
    const refresh = f.state.refreshFragmentConfig();
    const before = f.state.getFragmentClipperConfig();
    f.state.stopOptionsLifecycle();
    f.listeners[0]?.(disabled);
    f.pending.resolve(enabled);
    await refresh;
    expect(f.state.getFragmentClipperConfig()).toBe(before);
    expect(f.off).toHaveBeenCalledOnce();
  });

  it('reads the saved trigger on an early gesture when no subscription snapshot arrives', async () => {
    const f = fixture();
    const selected = vi.fn<(mode: string) => void>();
    f.state.startOptionsLifecycle();
    f.state.withSelectionConfig(() =>
      selected(f.state.getFragmentClipperConfig().selectionTriggerMode)
    );
    expect(selected).not.toHaveBeenCalled();
    f.pending.resolve(enabled);
    await vi.waitFor(() => expect(selected).toHaveBeenCalledWith('direct'));
    expect(f.get).toHaveBeenCalledOnce();
  });

  it('handles the latest selection with the first saved snapshot and drops suspended gestures', () => {
    const native = observePageTransitions();
    const f = fixture();
    const stale = vi.fn();
    const applied: string[] = [];
    const select = () => applied.push(f.state.getFragmentClipperConfig().selectionTriggerMode);
    f.state.startOptionsLifecycle();
    f.state.withSelectionConfig(stale);
    f.state.withSelectionConfig(select);
    expect(applied).toEqual([]);
    f.listeners[0]?.(enabled);
    f.state.withSelectionConfig(select);
    expect(applied).toEqual(['direct', 'direct']);
    native('pagehide');
    native('pageshow');
    f.state.withSelectionConfig(stale);
    f.state.stopOptionsLifecycle();
    f.listeners[1]?.(enabled);
    expect(stale).not.toHaveBeenCalled();
  });

  it('is idempotent and refreshes once on BFCache resume', () => {
    const native = observePageTransitions();
    const f = fixture();
    f.state.startOptionsLifecycle();
    f.state.startOptionsLifecycle();
    expect(f.listeners).toHaveLength(1);
    expect(f.get).not.toHaveBeenCalled();
    native('pagehide');
    native('pageshow');
    f.listeners[1]?.(disabled);
    f.listeners[0]?.(enabled);
    expect(f.get).not.toHaveBeenCalled();
    expect(f.listeners).toHaveLength(2);
    expect(f.state.getFragmentClipperConfig().selectionTriggerMode).toBe('disabled');
  });
});
