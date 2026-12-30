/* @vitest-environment jsdom */

import { observePageTransitions } from '../../utils/pageTransition';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorageService } from '../../../src/platform/preview/memoryStorage';
import {
  __setContentBootstrapLoadersForTests,
  bootstrapContentScript,
  getContentService,
  resetGlobalContentContext
} from '../../../src/content/bootstrap';
import { createClipperDialogPromptGateway } from '../../../src/content/clipper/presentation/clipperDialogPrompt';
import { ReaderDialogPanel } from '../../../src/content/reader/ui/ReaderDialogPanel';
import { SupportPrompt } from '../../../src/content/ui/supportPrompt';
import { VideoDialogPanel } from '../../../src/content/video/ui/VideoDialogPanel';
import type { PopupCoordinator } from '../../../src/content/runtime/popupCoordinator';
import {
  registerMockRepositories,
  registry,
  resetGlobalRegistry,
  TOKENS,
  repositoryContainer
} from '@shared/di';
import type { PlatformServices } from '../../../src/platform/types';
import type {
  ReaderPanelCallbacks,
  ReaderPanelTexts
} from '../../../src/content/reader/application/readerPanelModel';
import type {
  VideoPanelCallbacks,
  VideoPanelTexts
} from '../../../src/content/video/application/videoPanelModel';
import type { StyleAttachmentHandle } from '../../../src/ui/foundation/style-host';
import type { I18nResource } from '@i18n';
import {
  MockClipRepository,
  MockMessagingRepository,
  MockNavigationRepository,
  MockOptionsRepository,
  MockReaderRepository,
  MockVideoRepository,
  MockYamlRepository
} from '../../utils/repositories';

type StyleAttachmentHandleMock = StyleAttachmentHandle & {
  dispose: ReturnType<typeof vi.fn<StyleAttachmentHandle['dispose']>>;
};
type I18nContextModule = typeof import('../../../src/content/i18n/context');

function createStyleAttachmentHandle(root: ShadowRoot): StyleAttachmentHandleMock {
  return {
    ready: Promise.resolve({ status: 'ready' }),
    refresh: vi.fn<StyleAttachmentHandle['refresh']>(() => Promise.resolve({ status: 'ready' })),
    dispose: vi.fn(() => expect(root.host.isConnected).toBe(true))
  };
}

const ensureContentI18nMock = vi.hoisted(() => vi.fn(() => Promise.resolve(undefined)));
const getContentI18nBinderMock = vi.hoisted(() => vi.fn(() => null));
const getContentI18nResourceMock = vi.hoisted(() => vi.fn<() => I18nResource | null>(() => null));
const getContentMessagesMock = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({
      clipDialogTitle: 'Clip Selection',
      clipDialogInstructions: 'Use Tab to move between controls.',
      cancelButton: 'Cancel',
      clipButton: 'Save',
      openReaderButton: 'Open reader',
      addToReaderButton: 'Add to reader',
      openVideoModeButton: 'Enter video mode',
      commentLabel: 'Comment',
      commentPlaceholder: 'Add a note',
      clipperCommentEditCompleted: 'Done',
      clipperShortcutHintDoubleEnter: 'Double enter',
      clipperShortcutDoubleEnter: 'Double enter',
      clipperShortcutHintModifierEnter: 'Modifier enter',
      clipperShortcutModifierEnter: 'Cmd+Enter',
      clipperShortcutHintEscape: 'Escape',
      clipperShortcutEsc: 'Esc',
      supportPromptDialogLabel: 'Support Zendio',
      supportPromptTitle: 'Support Zendio',
      supportPromptKoFiTitle: 'Ko-fi',
      supportPromptKoFiDescription: 'Buy me a coffee',
      supportPromptAfdianTitle: '微信赞赏',
      supportPromptAfdianDescription: '扫码支持',
      supportPromptGithubTitle: 'GitHub',
      supportPromptGithubDescription: 'File feedback',
      supportPromptFeedbackGroupLabel: 'Quick feedback',
      supportPromptLikeLabel: 'Thumbs up',
      supportPromptDislikeLabel: 'Thumbs down',
      supportPromptDismiss: 'Click outside to close',
      supportPromptStatusSuccess: 'Sent',
      supportPromptStatusSuccessWithVault: 'Sent to {vault}',
      supportPromptStatusWarning: 'Saved with warning',
      supportPromptStatusWarningWithReason: 'Saved with warning: {reason}',
      supportPromptStatusFailure: 'Failed',
      supportPromptStatusFailureWithReason: 'Failed: {reason}',
      supportPromptLikeThankYou: 'Thanks!',
      supportPromptReviewLinkLabel: 'Write review',
      supportPromptReviewAcknowledgedLabel: 'I already reviewed',
      supportPromptDislikeToastTitle: 'Share feedback',
      supportPromptDislikeRedditLinkLabel: 'Reddit',
      supportPromptDislikeQrLinkLabel: '小红书',
      supportPromptDislikeQrCaption: '使用小红书扫码入群',
      supportPromptDislikeQrPlaceholder: 'QR soon'
    })
  )
);

vi.mock('../../../src/content/i18n/context', async (importOriginal) => ({
  ...(await importOriginal<I18nContextModule>()),
  ensureContentI18n: ensureContentI18nMock,
  getContentI18nBinder: getContentI18nBinderMock,
  getContentI18nResource: getContentI18nResourceMock,
  getContentMessages: getContentMessagesMock
}));

const initializeClipperStylesMock = vi.hoisted(() => vi.fn(() => Promise.resolve(undefined)));
const clipperStyleHandles = vi.hoisted<StyleAttachmentHandleMock[]>(() => []);
const applyClipperStylesMock = vi.hoisted(() =>
  vi.fn((root: ShadowRoot) => {
    const handle = createStyleAttachmentHandle(root);
    clipperStyleHandles.push(handle);
    return handle;
  })
);
vi.mock('../../../src/content/clipper/shared/styleSheetManager', () => ({
  clipperStyleSheetManager: {
    initialize: initializeClipperStylesMock,
    applyClipperStyles: applyClipperStylesMock
  }
}));

const initializePanelStylesMock = vi.hoisted(() => vi.fn());
const panelStyleHandles = vi.hoisted<StyleAttachmentHandleMock[]>(() => []);
const applyReaderStylesMock = vi.hoisted(() =>
  vi.fn((root: ShadowRoot) => {
    const handle = createStyleAttachmentHandle(root);
    panelStyleHandles.push(handle);
    return handle;
  })
);
vi.mock('../../../src/content/shared/panels/styleSheetManager', () => ({
  prepareStyleHost: (host: HTMLElement) => {
    host.hidden = true;
    host.setAttribute('aria-busy', 'true');
  },
  revealStyleHost: async (host: HTMLElement, attachment: StyleAttachmentHandle) => {
    const result = await attachment.ready;
    if (result.status !== 'ready') return false;
    host.removeAttribute('aria-busy');
    if (host.dataset.aiobStyleReveal === 'true') host.hidden = false;
    return true;
  },
  panelStyleSheetManager: {
    initialize: initializePanelStylesMock,
    applyReaderStyles: applyReaderStylesMock,
    applyVideoStyles: applyReaderStylesMock,
    applyPromptTaskStyles: applyReaderStylesMock
  }
}));

const loadExtensionStyleMock = vi.hoisted(() =>
  vi.fn((path: string) => Promise.resolve(`/* ${path} */ .stitch-runtime{display:block;}`))
);
vi.mock('../../../src/content/clipper/shared/styleRegistry', () => ({
  loadExtensionStyle: loadExtensionStyleMock
}));

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

const readerTexts: ReaderPanelTexts = {
  title: 'Reader Panel',
  status: 'Ready',
  counter: '{count} highlights',
  counterZero: 'No highlights',
  finish: 'Finish',
  cancel: 'Cancel',
  hint: 'hint',
  highlightEditLabel: 'Edit',
  highlightDeleteLabel: 'Delete',
  highlightNoComment: 'Add note',
  highlightSaveLabel: 'Save',
  highlightCancelLabel: 'Cancel',
  highlightEditPlaceholder: 'Enter note',
  highlightFocusLabel: 'Focus {index}'
};

const readerCallbacks: ReaderPanelCallbacks = {
  onFinish: vi.fn(),
  onCancel: vi.fn(),
  onDeleteHighlight: vi.fn(),
  onFocusHighlight: vi.fn(),
  onSubmitHighlightEdit: vi.fn()
};

const videoTexts: VideoPanelTexts = {
  title: 'Video Panel',
  status: 'Ready',
  counter: '{count} captures',
  counterZero: 'No captures',
  add: 'Add',
  finish: 'Finish',
  cancel: 'Cancel',
  hint: 'Pick a moment',
  captureEditLabel: 'Edit',
  captureDeleteLabel: 'Delete',
  captureNoComment: 'Add comment',
  captureSaveLabel: 'Save',
  captureCancelLabel: 'Cancel',
  captureEditPlaceholder: 'Write a note',
  captureFocusLabel: 'Focus {index}'
};

const videoCallbacks: VideoPanelCallbacks = {
  onAddCapture: vi.fn(),
  onFinish: vi.fn(),
  onCancel: vi.fn(),
  onDeleteCapture: vi.fn(),
  onFocusCapture: vi.fn(),
  onToggleScreenshot: vi.fn(),
  onSubmitCaptureEdit: vi.fn()
};

describe('content popup coordinator lifecycle', () => {
  let native: ReturnType<typeof observePageTransitions>;
  beforeEach(() => {
    vi.clearAllMocks();
    getContentI18nResourceMock.mockReturnValue(null);
    clipperStyleHandles.length = 0;
    panelStyleHandles.length = 0;
    document.body.innerHTML = '';
    resetGlobalContentContext();
    resetGlobalRegistry();
    registry.reset();
    repositoryContainer.reset();

    const storage = createMemoryStorageService();
    const platformServices = {
      storage,
      runtime: {
        getURL: (path: string) => `chrome-extension://${path}`
      }
    } as PlatformServices;

    __setContentBootstrapLoadersForTests({
      loadPlatformModule: () => ({
        getPlatformServices: () => platformServices
      }),
      loadStyleManagers: () => ({
        clipperStyleSheetManager: {
          initialize: () => {
            void initializeClipperStylesMock();
          }
        },
        panelStyleSheetManager: { initialize: initializePanelStylesMock }
      })
    });

    registerMockRepositories({
      options: MockOptionsRepository,
      messaging: MockMessagingRepository,
      yaml: MockYamlRepository,
      clip: MockClipRepository,
      video: MockVideoRepository,
      reader: MockReaderRepository,
      navigation: MockNavigationRepository
    });

    native = observePageTransitions();
    bootstrapContentScript(storage);

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      writable: true,
      value: false
    });
  });

  afterEach(() => {
    resetGlobalContentContext();
    resetGlobalRegistry();
    registry.reset();
    repositoryContainer.reset();
    __setContentBootstrapLoadersForTests(null);
    document.body.innerHTML = '';
  });

  async function openAllPopups() {
    const reader = new ReaderDialogPanel({ callbacks: readerCallbacks, texts: readerTexts });
    reader.show();

    const video = new VideoDialogPanel({ callbacks: videoCallbacks, texts: videoTexts });
    video.show();

    const support = new SupportPrompt(document);
    await support.show({ status: 'success', vaultName: 'Main Vault' });

    const clipperGateway = createClipperDialogPromptGateway();
    void clipperGateway.requestSelectionAction({
      selectedText: 'Hello popup coordinator',
      allowReaderMode: true,
      readerModeBehavior: 'start'
    });
    await flushPromises();
    await flushPromises();

    return {
      reader,
      video,
      support,
      popupCoordinator: getContentService<PopupCoordinator>(TOKENS.dialogRegistry)
    };
  }

  function expectReaderAndVideoVisible(reader: ReaderDialogPanel, video: VideoDialogPanel): void {
    expect(reader.element.hidden).toBe(false);
    expect(video.element.hidden).toBe(false);
  }

  it('lets a full-page destination choice replace both active and delayed save progress', async () => {
    const support = new SupportPrompt(document);
    await support.show({ status: 'progress' });
    expect(document.getElementById('aiob-support-prompt')).toBeTruthy();
    const choice = createClipperDialogPromptGateway().requestSelectionAction({
      selectedText: 'Review destination',
      pagePayload: { markdown: 'Original page' },
      allowReaderMode: false,
      readerModeBehavior: 'start'
    });
    await flushPromises();
    await flushPromises();
    expect(document.getElementById('obsidian-clipper-dialog')).toBeTruthy();
    expect(document.getElementById('aiob-support-prompt')).toBeNull();
    await support.show({ status: 'progress' });
    expect(document.getElementById('aiob-support-prompt')).toBeNull();
    getContentService<PopupCoordinator>(TOKENS.dialogRegistry).closeTransient();
    await expect(choice).resolves.toMatchObject({ action: 'cancel' });
    await support.show({ status: 'success' });
    expect(document.getElementById('aiob-support-prompt')).toBeTruthy();
  });

  it('transient-closes clipper and support prompt while preserving reader and video panels on visibilitychange', async () => {
    const { reader, video, popupCoordinator } = await openAllPopups();

    expect(document.getElementById('obsidian-clipper-dialog')).toBeTruthy();
    expect(document.getElementById('aiob-support-prompt')).toBeTruthy();
    expect(reader.element.hidden).toBe(false);
    expect(video.element.hidden).toBe(false);
    expect(reader.element.shadowRoot?.querySelector('.resource-modal--session')).toBeTruthy();
    expect(video.element.shadowRoot?.querySelector('.resource-modal--session')).toBeTruthy();
    expect(popupCoordinator.getActive()).toBeTruthy();

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));

    expect(document.getElementById('obsidian-clipper-dialog')).toBeNull();
    expect(document.getElementById('aiob-support-prompt')).toBeNull();
    expectReaderAndVideoVisible(reader, video);
    expect(popupCoordinator.getActive()).toBe(video);
    expect(panelStyleHandles[0]?.dispose).not.toHaveBeenCalled();
    expect(panelStyleHandles[1]?.dispose).not.toHaveBeenCalled();
    expect(panelStyleHandles[2]?.dispose).toHaveBeenCalledTimes(1);
    expect(clipperStyleHandles[0]?.dispose).toHaveBeenCalledTimes(1);
  });

  it('keeps both sessions visible on scripted pagehide with an open clipper', async () => {
    const { reader, video } = await openAllPopups();
    expect(document.getElementById('obsidian-clipper-dialog')).toBeTruthy();
    for (const event of [
      new Event('pagehide'),
      new PageTransitionEvent('pagehide'),
      new PageTransitionEvent('pagehide', { persisted: false }),
      new PageTransitionEvent('pagehide', { persisted: true })
    ]) {
      window.dispatchEvent(event);
      expectReaderAndVideoVisible(reader, video);
      expect(document.getElementById('obsidian-clipper-dialog')).toBeTruthy();
    }
  });

  it('transient-closes clipper and support prompt while preserving reader and video panels on bfcache pagehide', async () => {
    const { reader, video, popupCoordinator } = await openAllPopups();

    native('pagehide', true);

    expect(document.getElementById('obsidian-clipper-dialog')).toBeNull();
    expect(document.getElementById('aiob-support-prompt')).toBeNull();
    expectReaderAndVideoVisible(reader, video);
    expect(popupCoordinator.getActive()).toBe(video);
    expect(panelStyleHandles[2]?.dispose).toHaveBeenCalledTimes(1);
    expect(clipperStyleHandles[0]?.dispose).toHaveBeenCalledTimes(1);
  });
});
