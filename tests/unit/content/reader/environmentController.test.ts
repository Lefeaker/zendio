/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReaderEnvironmentController } from '@content/reader/environmentController';
import type { ReaderSessionMessages } from '@content/reader/sessionMessages';
import type { VideoSessionMessages } from '@content/video/sessionMessages';
import { disposeContentI18n, ensureContentI18n } from '@content/i18n/context';
import { initializeVideoSessionEnvironment } from '@content/video/videoSessionBootstrap';
import { VideoSessionState } from '@content/video/sessionState';
import { DEFAULT_OPTIONS } from '@shared/config';
import { MockOptionsRepository } from '../../../utils/repositories/MockOptionsRepository';
import { createTestPlatformHarness } from '../../../utils/platformTestHarness';

afterEach(() => {
  disposeContentI18n();
  vi.restoreAllMocks();
});

describe('content session environment', () => {
  it('uses the normalized live fragment snapshot without reading it again', async () => {
    const harness = createTestPlatformHarness({ language: 'en' });
    harness.configure();
    const optionsRepository = new MockOptionsRepository();
    const read = vi.spyOn(optionsRepository, 'get');
    const onFragmentConfigUpdate = vi.fn();
    const reader = new ReaderEnvironmentController(
      { doc: document, optionsRepository },
      { onMessagesUpdate: vi.fn(), onFragmentConfigUpdate }
    );
    try {
      await reader.start();
      await optionsRepository.patch({
        path: ['fragmentClipper', 'selectionTriggerMode'],
        value: 'direct'
      });
      await optionsRepository.patch({
        path: ['fragmentClipper', 'selectionTriggerMode'],
        value: 'disabled'
      });
      expect(onFragmentConfigUpdate.mock.calls.at(-1)?.[0]).toMatchObject({
        selectionTriggerMode: 'disabled'
      });
      expect(read).not.toHaveBeenCalled();

      reader.stop();
      const applied = onFragmentConfigUpdate.mock.calls.length;
      await optionsRepository.patch({
        path: ['fragmentClipper', 'selectionTriggerMode'],
        value: 'direct'
      });
      expect(onFragmentConfigUpdate).toHaveBeenCalledTimes(applied);
    } finally {
      reader.stop();
    }
  });

  it('shares a single locale loader across Reader and Video and removes stopped consumers', async () => {
    const harness = createTestPlatformHarness({ language: 'en' });
    harness.configure();
    const watch = vi.spyOn(harness.storage.sync, 'watchKey');
    const onMessagesUpdate = vi.fn<(messages: ReaderSessionMessages) => void>();
    const updateVideoMessages = vi.fn<(messages: VideoSessionMessages) => void>();
    const reader = new ReaderEnvironmentController(
      { doc: document, optionsRepository: new MockOptionsRepository() },
      { onMessagesUpdate, onFragmentConfigUpdate: vi.fn() }
    );
    const state = new VideoSessionState(DEFAULT_OPTIONS.readingSession.highlightTheme);
    try {
      await Promise.all([
        reader.start(),
        initializeVideoSessionEnvironment({
          doc: document,
          state,
          dom: { registerInteractionHandlers: vi.fn() },
          interactionHandlers: {},
          selectionCaptureController: { start: vi.fn() },
          refreshHint: vi.fn(),
          updateMessages: updateVideoMessages,
          updatePanelTexts: vi.fn()
        } as unknown as Parameters<typeof initializeVideoSessionEnvironment>[0])
      ]);
      expect(watch.mock.calls.filter(([key]) => key === 'language')).toHaveLength(1);
      expect(onMessagesUpdate).toHaveBeenCalledOnce();
      expect(updateVideoMessages).toHaveBeenCalledOnce();
      const readerTitle = onMessagesUpdate.mock.calls[0]?.[0].panel.title;
      const videoTitle = updateVideoMessages.mock.calls[0]?.[0].panel.title;
      await harness.storage.sync.set('language', 'zh-CN');
      await vi.waitFor(() => {
        expect(onMessagesUpdate).toHaveBeenCalledTimes(2);
        expect(updateVideoMessages).toHaveBeenCalledTimes(2);
      });
      expect(onMessagesUpdate.mock.calls[1]?.[0].panel.title).not.toBe(readerTitle);
      expect(updateVideoMessages.mock.calls[1]?.[0].panel.title).not.toBe(videoTitle);

      reader.stop();
      state.stopLanguageWatcher?.();
      await harness.storage.sync.set('language', 'fr');
      await ensureContentI18n(document);
      expect(onMessagesUpdate).toHaveBeenCalledTimes(2);
      expect(updateVideoMessages).toHaveBeenCalledTimes(2);
    } finally {
      reader.stop();
      state.stopLanguageWatcher?.();
    }
  });
});
