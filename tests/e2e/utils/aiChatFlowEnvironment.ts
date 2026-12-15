import { beforeEach, onTestFinished, vi } from 'vitest';
import {
  createChromeMock,
  type ChromeStorageGet,
  type ChromeStorageSet
} from '../../utils/chromeMocks';
import {
  assignGlobalValues,
  captureGlobalSnapshot,
  mockDate,
  restoreGlobalSnapshot
} from '../../utils/globalTestHelpers';

type AiChatFlowEnvironment = {
  now?: string;
  fakeTimers?: boolean;
  storage?: { includeTimestamps: boolean; userName: string };
};

export function useAiChatFlowEnvironment({
  now = '2025-03-04T05:06:07Z',
  fakeTimers = false,
  storage = { includeTimestamps: true, userName: 'Analyst' }
}: AiChatFlowEnvironment = {}): void {
  beforeEach(() => {
    const snapshot = captureGlobalSnapshot();
    const restoreClock = fakeTimers ? () => vi.useRealTimers() : mockDate(now);
    onTestFinished(() => {
      restoreClock();
      restoreGlobalSnapshot(snapshot);
    });
    if (fakeTimers) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(now));
    }

    const chrome = createChromeMock({
      get: vi.fn<ChromeStorageGet>((_keys, callback) => {
        callback({ options: { aiChat: { ...storage }, deepResearch: { pureMode: false } } });
      }),
      set: vi.fn<ChromeStorageSet>((_items, callback) => callback?.()),
      addListener: vi.fn(),
      removeListener: vi.fn()
    });
    assignGlobalValues({ chrome });
  });
}
