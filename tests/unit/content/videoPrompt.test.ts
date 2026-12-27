/* @vitest-environment jsdom */
import { observePageTransitions } from '../../utils/pageTransition';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { VideoPromptDependencies } from '@content/video/videoPromptDependencies';
import type { RuntimeService } from '@platform/interfaces/runtime';
import type {
  StorageAreaService,
  StorageChange,
  StorageService
} from '@platform/interfaces/storage';
import type { IVideoRepository } from '@shared/repositories/IVideoRepository';
import type { VideoOptions } from '@shared/types/options';
import { VIDEO_CONTROL_BAR_LOGO_PATH, VIDEO_MODE_PANEL_ICON_PATH } from '@shared/assets/iconPaths';
import { DEFAULT_RUNTIME_MESSAGES } from '@i18n';
import type { StyleAttachmentHandle } from '@ui/foundation/style-host';
import { intervalId } from '../../utils/typeHelpers';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type TestPromptElementOptions = {
  id: string;
  label: string;
  shortcut: string;
  getIconUrl?: () => string | null;
  onPrimaryAction: () => void;
};

type TestPromptElementResult = {
  container: HTMLDivElement;
  bubble: HTMLButtonElement;
};

type TestDragHandlers = {
  onPositionCommitted: (placement: { side: string; left: number; top: number }) => void;
  savePromptPosition: () => void;
};

type PromptPosition = {
  x: number;
  y: number;
};

type VideoOptionsStub = VideoOptions;

const DEFAULT_SCREENSHOT_ATTACHMENT: VideoOptions['screenshotAttachment'] = {
  locationTemplate: 'Videos/{title}/assets',
  fileNameTemplate: '{title}-{timestamp}',
  markdownUrlFormat: './assets/{fileName}'
};

const loadExtensionStyleMock = vi.hoisted(() =>
  vi.fn((path: string) => Promise.resolve(`/* ${path} */ .stitch-runtime{display:block;}`))
);
vi.mock('../../../src/content/clipper/shared/styleRegistry', () => ({
  loadExtensionStyle: loadExtensionStyleMock
}));

const ensureContentI18nMock = vi.hoisted(() =>
  vi.fn<(...args: []) => Promise<void>>(() => Promise.resolve())
);
const localeListeners = vi.hoisted(
  () => new Set<(resource: { messages: Record<string, string> }) => void>()
);
const publishLocale = async () => {
  const messages = await getContentMessagesMock();
  for (const listener of localeListeners) listener({ messages });
};
const getContentMessagesMock = vi.hoisted(() =>
  vi.fn<(...args: []) => Promise<Record<string, string>>>(() =>
    Promise.resolve({
      videoPromptTitle: 'Clip video',
      videoPromptAction: 'Start video mode',
      videoControlBarNotePlaceholder: 'Add note',
      videoControlBarNoteAriaLabel: 'Add video note',
      videoControlBarAutoPauseLabel: 'Pause video while editing',
      videoControlBarScreenshotLabel: 'Capture current video frame'
    })
  )
);
vi.mock('../../../src/content/i18n/context', () => ({
  ensureContentI18n: ensureContentI18nMock,
  subscribeContentI18n: (listener: (resource: { messages: Record<string, string> }) => void) => {
    localeListeners.add(listener);
    void getContentMessagesMock().then((messages) => {
      if (localeListeners.has(listener)) listener({ messages });
    });
    return () => localeListeners.delete(listener);
  }
}));

const detectVideoIdentityMock = vi.hoisted(() =>
  vi.fn(() => ({
    platform: 'youtube',
    id: 'abc123'
  }))
);
vi.mock('../../../src/content/video/utils', () => ({
  detectVideoIdentity: detectVideoIdentityMock
}));

const observerCallbacks = vi.hoisted(() => [] as Array<() => void>);
const controlTargetState = vi.hoisted(() => ({ current: null as Element | null }));
const controlObserverRootState = vi.hoisted(() => ({ current: null as Element | null }));
const controlTargetObservers = vi.hoisted(
  () => [] as Array<{ onTarget(target: Element): void; stop: ReturnType<typeof vi.fn> }>
);
const matchesSupportedVideoHostMock = vi.hoisted(() => vi.fn(() => true));
const hasPlayableVideoMock = vi.hoisted(() => vi.fn(() => true));
const isValidVideoPlayPageMock = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../../src/content/video/videoPromptObserver', () => ({
  findVideoControlTarget: vi.fn(() => controlTargetState.current),
  findVideoControlObserverRoot: vi.fn(() => controlObserverRootState.current),
  isIgnoredVideoMutationNode: vi.fn(() => false),
  observeVideoControlTarget: vi.fn((options: { onTarget(target: Element): void }) => {
    const stop = vi.fn();
    controlTargetObservers.push({ onTarget: options.onTarget, stop });
    return stop;
  }),
  matchesSupportedVideoHost: matchesSupportedVideoHostMock,
  hasPlayableVideo: hasPlayableVideoMock,
  isValidVideoPlayPage: isValidVideoPlayPageMock
}));

const ensureVideoControlBarButtonMock = vi.hoisted(() =>
  vi.fn(
    (options: {
      doc: Document;
      preferences: { autoPauseEnabled: boolean; captureScreenshotEnabled: boolean };
      texts?: {
        notePlaceholder: string;
        noteAriaLabel: string;
        autoPauseLabel: string;
        screenshotLabel: string;
      };
      getIconUrl?: () => string | null;
      onPreferencesChange(preferences: {
        autoPauseEnabled: boolean;
        captureScreenshotEnabled: boolean;
      }): void;
      onPopoverOpen?(preferences: {
        autoPauseEnabled: boolean;
        captureScreenshotEnabled: boolean;
      }): void;
      onPopoverDismiss?(preferences: {
        autoPauseEnabled: boolean;
        captureScreenshotEnabled: boolean;
      }): void;
      onPrimaryAction(
        preferences: {
          autoPauseEnabled: boolean;
          captureScreenshotEnabled: boolean;
        },
        payload?: { comment?: string; source?: string }
      ): boolean | PromiseLike<boolean>;
      onPopoverClose?(
        reason: 'submit',
        preferences: { autoPauseEnabled: boolean; captureScreenshotEnabled: boolean }
      ): void;
    }) => {
      const button = options.doc.createElement('button');
      button.className = 'aiob-video-control-bar-button';
      button.dataset.aiobVideoControlBarButton = 'true';
      button.addEventListener('click', () => {
        void Promise.resolve(options.onPrimaryAction(options.preferences)).catch(() => undefined);
      });
      options.doc.body.appendChild(button);
      return true;
    }
  )
);
const removeVideoControlBarButtonMock = vi.hoisted(() =>
  vi.fn((doc: Document) => {
    doc.querySelectorAll('.aiob-video-control-bar-button').forEach((button) => button.remove());
  })
);
vi.mock('../../../src/content/video/videoControlBarButton', () => ({
  ensureVideoControlBarButton: ensureVideoControlBarButtonMock,
  removeVideoControlBarButton: removeVideoControlBarButtonMock
}));

const dragHandlersRef = vi.hoisted(() => ({ current: null as TestDragHandlers | null }));
const updatePromptLabelsMock = vi.hoisted(() =>
  vi.fn<(...args: [HTMLDivElement, string, string]) => void>((element, label, shortcut) => {
    element.dataset.label = label;
    element.dataset.shortcut = shortcut;
  })
);
const lastRendererConfig = vi.hoisted(() => ({ current: null as TestPromptElementOptions | null }));
const createPromptElementMock = vi.hoisted(() =>
  vi.fn<(...args: [config: TestPromptElementOptions]) => TestPromptElementResult>((config) => {
    lastRendererConfig.current = config;
    const container = document.createElement('div');
    container.id = config.id;
    container.dataset.stitchSurface = 'video-floating-prompt';
    const bubble = document.createElement('button');
    bubble.className = 'video-floating-prompt__bubble';
    container.appendChild(bubble);
    return { container, bubble };
  })
);
const attachDragHandlersMock = vi.hoisted(() =>
  vi.fn<(...args: [handlers: TestDragHandlers]) => void>((handlers) => {
    dragHandlersRef.current = handlers;
  })
);
vi.mock('../../../src/content/video/videoPromptRenderer', () => ({
  createPromptElement: createPromptElementMock,
  attachDragHandlers: attachDragHandlersMock,
  updatePromptLabels: updatePromptLabelsMock
}));

const startVideoSessionMock = vi.hoisted(() =>
  vi.fn<(...args: [{ initialCollapsed?: boolean }?]) => Promise<void>>(() => Promise.resolve())
);
const addCurrentTimestampMock = vi.hoisted(() =>
  vi.fn<
    (
      ...args: [
        'button' | 'note-input' | undefined,
        {
          captureScreenshot?: boolean;
          pauseVideo?: boolean;
          beginEditing?: boolean;
          collapseAfterCapture?: boolean;
        }
      ]
    ) => Promise<boolean>
  >(() => Promise.resolve(true))
);
const videoSessionFactoryMock = vi.hoisted(() =>
  vi.fn(() => ({
    start: startVideoSessionMock,
    addCurrentTimestamp: addCurrentTimestampMock
  }))
);
vi.mock('../../../src/content/video/session', () => ({
  VideoSession: videoSessionFactoryMock
}));

const setIntervalSpy = vi.hoisted(() => vi.fn<typeof window.setInterval>());

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

function getPromptFromShadowDom(): HTMLElement | null {
  return (
    Array.from(document.body.children)
      .map(
        (element) =>
          element.shadowRoot?.querySelector<HTMLElement>('#aiob-video-floating-prompt') ?? null
      )
      .find((element): element is HTMLElement => element !== null) ?? null
  );
}

type PromptStateSnapshot = {
  hasCustomPosition: boolean;
  left: number | null;
  top: number | null;
};

type VideoPromptDebugCounters = {
  evaluateCount: number;
  controlButtonSyncCount: number;
  floatingPromptMountCount: number;
};

type VideoPromptTestUtils = {
  setDependenciesForTests(deps: VideoPromptDependencies): void;
  resetDependenciesForTests(): void;
  getPromptStateForTests(): PromptStateSnapshot;
  getDebugCountersForTests(): VideoPromptDebugCounters;
  resetDebugCountersForTests(): void;
  cleanupPromptForTests(): void;
};

type VideoPromptTestModule = {
  initVideoPrompt(dependencies?: VideoPromptDependencies): Promise<void>;
};

type LoadedVideoPromptTestModule = VideoPromptTestModule & {
  __videoPromptTestUtils: VideoPromptTestUtils;
};

async function loadPromptModule(): Promise<LoadedVideoPromptTestModule> {
  const [module, harness] = await Promise.all([
    vi.importActual<VideoPromptTestModule>('../../../src/content/video/prompt'),
    vi.importActual<{ __videoPromptTestUtils: VideoPromptTestUtils }>(
      '../../../src/content/video/videoPromptTestHarness'
    )
  ]);
  return { ...module, __videoPromptTestUtils: harness.__videoPromptTestUtils };
}

type TestDeps = {
  storage: StorageService & { session: StorageAreaService };
  runtime: RuntimeService;
  videoRepo: IVideoRepository;
  createVideoSession: typeof videoSessionFactoryMock;
  getRuntimeTheme: ReturnType<typeof vi.fn<(...args: []) => Promise<null>>>;
  emitConfigChange: (config: VideoOptionsStub) => void;
  triggerLanguageChange: () => void;
};

const createStorageAreaStub = (): StorageAreaService => {
  const get: StorageAreaService['get'] = () => Promise.resolve(undefined);
  const set: StorageAreaService['set'] = () => Promise.resolve(undefined);
  const getMany: StorageAreaService['getMany'] = () => Promise.resolve({});
  const setMany: StorageAreaService['setMany'] = () => Promise.resolve(undefined);
  const remove: StorageAreaService['remove'] = () => Promise.resolve(undefined);
  const clear: StorageAreaService['clear'] = () => Promise.resolve(undefined);
  const watchKey: StorageAreaService['watchKey'] = <T = unknown>(
    _key: string,
    callback: (value: T | undefined, change: StorageChange<T>) => void
  ) => {
    const dispose = vi.fn();
    const initialChange: StorageChange<T> = { oldValue: undefined, newValue: undefined };
    void callback(undefined, initialChange);
    return dispose;
  };
  const watchAll: StorageAreaService['watchAll'] = () => vi.fn();

  return { get, set, getMany, setMany, remove, clear, watchKey, watchAll };
};

function createTestDependencies(): TestDeps & VideoPromptDependencies {
  let configListener: ((config: VideoOptionsStub) => void) | null = null;

  const storage: StorageService & { session: StorageAreaService } = {
    sync: createStorageAreaStub(),
    local: createStorageAreaStub(),
    session: createStorageAreaStub()
  };
  const runtime: RuntimeService = {
    getURL: vi.fn<(...args: [string]) => string>((path) => `chrome-extension://mock/${path}`),
    getBrowserTarget: vi.fn<(...args: []) => 'chrome'>(() => 'chrome'),
    openOptionsPage: vi.fn<(...args: []) => Promise<void>>(() => Promise.resolve()),
    onInstalled: vi.fn<RuntimeService['onInstalled']>(() => vi.fn()),
    onStartup: vi.fn<RuntimeService['onStartup']>(() => vi.fn()),
    getManifest: vi.fn<(...args: []) => { version: string }>(() => ({ version: 'test' }))
  };

  const initialConfig: VideoOptions = {
    floatingPromptEnabled: true,
    promptButtonLabel: 'Clip video',
    promptShortcut: 'Ctrl+Shift+V',
    promptPosition: { x: 120, y: 200 },
    controlBarAutoPause: true,
    controlBarScreenshot: false,
    commentEditorAutoPause: false,
    screenshotAttachment: DEFAULT_SCREENSHOT_ATTACHMENT
  };
  const videoRepo: IVideoRepository = {
    getVideoConfig: vi.fn().mockResolvedValue(initialConfig),
    savePromptPosition: vi.fn<(...args: [PromptPosition]) => Promise<void>>(() =>
      Promise.resolve()
    ),
    saveControlBarPreferences: vi.fn<
      (
        ...args: [
          {
            autoPauseEnabled: boolean;
            captureScreenshotEnabled: boolean;
          }
        ]
      ) => Promise<void>
    >(() => Promise.resolve()),
    getPromptPosition: vi
      .fn<(...args: []) => Promise<PromptPosition | null>>()
      .mockResolvedValue({ x: 120, y: 200 }),
    sendVideoClip: vi.fn<IVideoRepository['sendVideoClip']>(() =>
      Promise.resolve({ success: true })
    ),
    onConfigChange: vi.fn<IVideoRepository['onConfigChange']>((callback) => {
      configListener = callback;
      callback(initialConfig);
      return vi.fn();
    })
  };

  const deps: TestDeps & VideoPromptDependencies = {
    storage,
    runtime,
    videoRepo,
    createVideoSession: videoSessionFactoryMock,
    getRuntimeTheme: vi.fn<(...args: []) => Promise<null>>(() => Promise.resolve(null)),
    emitConfigChange: (config) => configListener?.(config),
    triggerLanguageChange: () => void publishLocale()
  };

  return deps;
}

describe('video prompt', () => {
  let currentTestUtils: VideoPromptTestUtils | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    vi.resetModules();
    observerCallbacks.length = 0;
    controlTargetState.current = null;
    controlObserverRootState.current = document.createElement('div');
    controlTargetObservers.length = 0;
    dragHandlersRef.current = null;
    lastRendererConfig.current = null;
    ensureVideoControlBarButtonMock.mockClear();
    removeVideoControlBarButtonMock.mockClear();
    matchesSupportedVideoHostMock.mockClear();
    hasPlayableVideoMock.mockClear();
    isValidVideoPlayPageMock.mockClear();
    updatePromptLabelsMock.mockClear();
    loadExtensionStyleMock.mockClear();
    loadExtensionStyleMock.mockImplementation((path: string) =>
      Promise.resolve(`/* ${path} */ .stitch-runtime{display:block;}`)
    );
    ensureContentI18nMock.mockClear();
    getContentMessagesMock.mockClear();
    detectVideoIdentityMock.mockClear();
    startVideoSessionMock.mockClear();
    addCurrentTimestampMock.mockClear();
    videoSessionFactoryMock.mockClear();
    setIntervalSpy.mockImplementation((callback: () => void) => {
      callback();
      return intervalId(0);
    });
    vi.spyOn(window, 'setInterval').mockImplementation(setIntervalSpy);
  });

  afterEach(async () => {
    await flushMicrotasks();
    currentTestUtils?.cleanupPromptForTests();
    await flushMicrotasks();
    vi.restoreAllMocks();
    currentTestUtils?.resetDependenciesForTests();
    currentTestUtils = null;
    dragHandlersRef.current = null;
    lastRendererConfig.current = null;
  });

  it('starts from the advertised shortcut only outside editors and only while active', async () => {
    const native = observePageTransitions();
    const runtime = await loadPromptModule();
    currentTestUtils = runtime.__videoPromptTestUtils;
    const deps = createTestDependencies();
    await runtime.initVideoPrompt(deps);
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();
    const press = (target: EventTarget) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'V',
          code: 'KeyV',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    const input = document.body.appendChild(document.createElement('input'));
    expect(press(input)).toBe(true);
    expect(deps.createVideoSession).not.toHaveBeenCalled();
    expect(press(document)).toBe(false);
    expect(deps.createVideoSession).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    native('pagehide');
    expect(press(document)).toBe(true);
    expect(deps.createVideoSession).toHaveBeenCalledTimes(1);
  });

  it('removes an already mounted shortcut during auto-restore and returns it on exit', async () => {
    const runtime = await loadPromptModule();
    currentTestUtils = runtime.__videoPromptTestUtils;
    currentTestUtils.setDependenciesForTests(createTestDependencies());
    await runtime.initVideoPrompt();
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();
    expect(getPromptFromShadowDom()).not.toBeNull();

    const { clearVideoSession, registerVideoSession } =
      await import('../../../src/content/runtime/contentSessionRegistry');
    const restored = {};
    registerVideoSession(restored, document);
    try {
      await flushMicrotasks();
      expect(getPromptFromShadowDom()).toBeNull();
    } finally {
      clearVideoSession(restored, document);
    }
    await flushMicrotasks();
    expect(getPromptFromShadowDom()).not.toBeNull();
  });

  it('joins an in-flight restore instead of opening a second session for the same page', async () => {
    const runtime = await loadPromptModule();
    currentTestUtils = runtime.__videoPromptTestUtils;
    const deps = createTestDependencies();
    await runtime.initVideoPrompt(deps);
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();
    const { clearVideoSession, registerVideoSession, trackDraftRestore } =
      await import('../../../src/content/runtime/contentSessionRegistry');
    let release!: () => void;
    trackDraftRestore(
      document,
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    lastRendererConfig.current?.onPrimaryAction();
    await flushMicrotasks();
    expect(deps.createVideoSession).not.toHaveBeenCalled();
    const restored = {};
    registerVideoSession(restored, document);
    try {
      release();
      await flushMicrotasks();
      expect(deps.createVideoSession).not.toHaveBeenCalled();
      expect(getPromptFromShadowDom()).toBeNull();
    } finally {
      clearVideoSession(restored, document);
    }
  });

  it('mounts prompt when evaluation passes and persists drag position', async () => {
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    expect(deps.videoRepo.getVideoConfig).not.toHaveBeenCalled();
    expect(deps.videoRepo.getPromptPosition).not.toHaveBeenCalled();
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();

    const prompt = getPromptFromShadowDom();
    expect(prompt).not.toBeNull();
    expect(lastRendererConfig.current?.label).toBe('Start video mode');
    expect(lastRendererConfig.current?.shortcut).toBe('CTRL+SHIFT+V');
    expect(lastRendererConfig.current?.getIconUrl?.()).toBe(
      `chrome-extension://mock/${VIDEO_MODE_PANEL_ICON_PATH}`
    );

    const state = currentTestUtils.getPromptStateForTests();
    expect(state.hasCustomPosition).toBe(true);
    expect(typeof state.left).toBe('number');
    expect(typeof state.top).toBe('number');

    dragHandlersRef.current?.onPositionCommitted({ side: 'right', left: 360, top: 210 });
    dragHandlersRef.current?.savePromptPosition();
    await flushMicrotasks();
    expect(deps.videoRepo.savePromptPosition).toHaveBeenCalledWith({ x: 360, y: 210 });

    expect(videoSessionFactoryMock).not.toHaveBeenCalled();
    lastRendererConfig.current?.onPrimaryAction();
    await flushMicrotasks();
    expect(videoSessionFactoryMock).toHaveBeenCalledTimes(1);
    expect(startVideoSessionMock).toHaveBeenCalledTimes(1);
  });

  it('does not start interval polling during prompt initialization', async () => {
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();

    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it('injects the control-bar button without mounting the floating prompt when controls exist', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();

    expect(document.querySelector('.aiob-video-control-bar-button')).toBeTruthy();
    expect(getPromptFromShadowDom()).toBeNull();
    expect(ensureVideoControlBarButtonMock).toHaveBeenCalled();
    expect(ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0]?.getIconUrl?.()).toBe(
      `chrome-extension://mock/${VIDEO_CONTROL_BAR_LOGO_PATH}`
    );
  });

  it('opens a control-bar capture with persisted preferences', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);
    const video = document.createElement('video');
    document.body.appendChild(video);
    let paused = false;
    Object.defineProperty(video, 'paused', {
      configurable: true,
      get: () => paused
    });
    const pauseSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {
      paused = true;
    });

    await module.initVideoPrompt();
    await flushMicrotasks();

    const controlOptions = ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0];
    expect(controlOptions?.preferences).toEqual({
      autoPauseEnabled: true,
      captureScreenshotEnabled: false
    });

    controlOptions?.onPreferencesChange({
      autoPauseEnabled: false,
      captureScreenshotEnabled: true
    });
    await flushMicrotasks();
    expect(deps.videoRepo.saveControlBarPreferences).toHaveBeenCalledWith({
      autoPauseEnabled: false,
      captureScreenshotEnabled: true
    });

    controlOptions?.onPopoverOpen?.({
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    controlOptions?.onPrimaryAction(
      {
        autoPauseEnabled: false,
        captureScreenshotEnabled: true
      },
      {
        comment: 'watch this',
        source: 'note-input'
      }
    );
    await flushMicrotasks();

    expect(videoSessionFactoryMock).toHaveBeenCalledTimes(1);
    expect(startVideoSessionMock).toHaveBeenCalledWith({ initialCollapsed: true });
    expect(addCurrentTimestampMock).toHaveBeenCalledWith('note-input', {
      comment: 'watch this',
      pauseVideo: false,
      captureScreenshot: true,
      beginEditing: false,
      resumePlayback: false,
      collapseAfterCapture: false
    });
  });

  it('submits a control-bar note without asking the capture save to resume playback', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();

    const controlOptions = ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0];
    controlOptions?.onPrimaryAction(
      {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      {
        comment: 'resume after save',
        source: 'note-input'
      }
    );
    await flushMicrotasks();

    expect(addCurrentTimestampMock).toHaveBeenCalledWith('note-input', {
      comment: 'resume after save',
      pauseVideo: false,
      captureScreenshot: true,
      beginEditing: false,
      resumePlayback: false,
      collapseAfterCapture: false
    });
  });

  it('keeps existing-session control-bar captures collapsed after capture', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();

    const existingSessionAddCurrentTimestamp = vi.fn(() => Promise.resolve());
    const existingSession = {
      addCurrentTimestamp: existingSessionAddCurrentTimestamp
    };
    const { clearVideoSession, registerVideoSession } =
      await import('../../../src/content/runtime/contentSessionRegistry');
    registerVideoSession(existingSession, document);

    try {
      const controlOptions = ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0];
      await controlOptions?.onPrimaryAction(
        {
          autoPauseEnabled: false,
          captureScreenshotEnabled: true
        },
        {
          comment: 'existing session note',
          source: 'note-input'
        }
      );

      expect(videoSessionFactoryMock).not.toHaveBeenCalled();
      expect(existingSessionAddCurrentTimestamp).toHaveBeenCalledWith('note-input', {
        comment: 'existing session note',
        pauseVideo: false,
        captureScreenshot: true,
        beginEditing: false,
        resumePlayback: false,
        collapseAfterCapture: true
      });
    } finally {
      clearVideoSession(existingSession, document);
    }
  });

  it('forwards both quick notes to the recovered session while the first capture is pending', async () => {
    const controls = document.body.appendChild(document.createElement('div'));
    controls.className = 'ytp-right-controls';
    controlTargetState.current = controls;
    const runtime = await loadPromptModule();
    currentTestUtils = runtime.__videoPromptTestUtils;
    const deps = createTestDependencies();
    await runtime.initVideoPrompt(deps);
    await flushMicrotasks();
    const { clearVideoSession, registerVideoSession, trackDraftRestore } =
      await import('../../../src/content/runtime/contentSessionRegistry');
    const capture = vi
      .fn<(source: string, options: { comment: string }) => Promise<void>>()
      .mockResolvedValue(undefined);
    let finish!: () => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const restored = { addCurrentTimestamp: capture };
    const submit = ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0]?.onPrimaryAction;
    const prefs = { autoPauseEnabled: true, captureScreenshotEnabled: true };
    trackDraftRestore(
      document,
      Promise.resolve().then(() => registerVideoSession(restored, document))
    );
    try {
      const first = submit?.(prefs, { comment: 'first', source: 'note-input' });
      const second = submit?.(prefs, { comment: 'second', source: 'note-input' });
      await flushMicrotasks();
      expect(capture.mock.calls.map((args) => args[1].comment)).toEqual(['first', 'second']);
      expect(deps.createVideoSession).not.toHaveBeenCalled();
      finish();
      await Promise.all([first, second]);
    } finally {
      clearVideoSession(restored, document);
    }
  });

  it('keeps auto-paused playback leased until an async control-bar capture finishes', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    let resolveCapture = (): void => {
      throw new Error('control-bar capture promise was not initialized');
    };
    const capturePromise = new Promise<boolean>((resolve) => {
      resolveCapture = () => resolve(true);
    });
    addCurrentTimestampMock.mockImplementationOnce(() => capturePromise);
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);
    const video = document.createElement('video');
    document.body.appendChild(video);
    let paused = false;
    Object.defineProperty(video, 'paused', {
      configurable: true,
      get: () => paused
    });
    const pauseSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {
      paused = true;
    });
    const playSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => {
      paused = false;
      return Promise.resolve();
    });

    await module.initVideoPrompt();
    await flushMicrotasks();

    const controlOptions = ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0];
    controlOptions?.onPopoverOpen?.({
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    const saved = controlOptions?.onPrimaryAction(
      {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      {
        comment: 'slow capture',
        source: 'note-input'
      }
    );
    await flushMicrotasks();

    paused = false;
    video.dispatchEvent(new Event('play'));

    expect(addCurrentTimestampMock).toHaveBeenCalled();
    expect(pauseSpy).toHaveBeenCalledTimes(2);
    expect(playSpy).not.toHaveBeenCalled();

    resolveCapture();
    expect(await saved).toBe(true);
    expect(playSpy).not.toHaveBeenCalled();
    controlOptions?.onPopoverClose?.('submit', {
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });

    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('resumes playback when an auto-paused control-bar popover is dismissed outside', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);
    const video = document.createElement('video');
    document.body.appendChild(video);
    let paused = false;
    Object.defineProperty(video, 'paused', {
      configurable: true,
      get: () => paused
    });
    const pauseSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {
      paused = true;
    });
    const playSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => {
      paused = false;
      return Promise.resolve();
    });

    await module.initVideoPrompt();
    await flushMicrotasks();

    const controlOptions = ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0];
    controlOptions?.onPopoverOpen?.({
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    controlOptions?.onPopoverDismiss?.({
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });

    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('opens a legacy control-bar capture without a typed note when called directly', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();

    const controlOptions = ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0];
    controlOptions?.onPrimaryAction({
      autoPauseEnabled: false,
      captureScreenshotEnabled: true
    });
    await flushMicrotasks();

    expect(videoSessionFactoryMock).toHaveBeenCalledTimes(1);
    expect(startVideoSessionMock).toHaveBeenCalledWith({ initialCollapsed: true });
    expect(addCurrentTimestampMock).toHaveBeenCalledWith('button', {
      pauseVideo: false,
      captureScreenshot: true,
      beginEditing: true,
      collapseAfterCapture: false
    });
  });

  it('ignores danmaku-only observer callbacks without remounting the prompt', async () => {
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();
    const initialMounts = createPromptElementMock.mock.calls.length;

    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();

    expect(createPromptElementMock).toHaveBeenCalledTimes(initialMounts);
  });

  it('does not resync control entry from unrelated page churn before the control target exists', async () => {
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();

    const initialControlSyncs = ensureVideoControlBarButtonMock.mock.calls.length;
    const initialPromptMounts = createPromptElementMock.mock.calls.length;
    controlTargetObservers.forEach(({ onTarget }) => {
      const unrelated = document.createElement('aside');
      unrelated.className = 'recommendations';
      document.body.appendChild(unrelated);
      onTarget(unrelated);
    });
    await flushMicrotasks();

    expect(ensureVideoControlBarButtonMock.mock.calls.length).toBe(initialControlSyncs);
    expect(createPromptElementMock.mock.calls.length).toBe(initialPromptMounts);
  });

  it('applies config updates and removes prompt when disabled', async () => {
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();

    const updatedConfig: VideoOptionsStub = {
      floatingPromptEnabled: true,
      promptButtonLabel: 'Quick clip',
      promptShortcut: 'Alt+Q',
      promptPosition: { x: 40, y: 80 },
      controlBarAutoPause: true,
      controlBarScreenshot: false,
      commentEditorAutoPause: false,
      screenshotAttachment: DEFAULT_SCREENSHOT_ATTACHMENT
    };
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(deps.videoRepo.onConfigChange).toHaveBeenCalledTimes(1);
    deps.emitConfigChange(updatedConfig);
    await flushMicrotasks();
    const lastLabelCall = updatePromptLabelsMock.mock.calls.at(-1);
    expect(lastLabelCall?.[1]).toBe('Quick clip');
    expect(lastLabelCall?.[2]).toBe('ALT+Q');

    const disabledConfig: VideoOptionsStub = {
      floatingPromptEnabled: false,
      promptButtonLabel: 'Hidden',
      promptShortcut: 'None',
      promptPosition: { x: 0, y: 0 },
      controlBarAutoPause: true,
      controlBarScreenshot: false,
      commentEditorAutoPause: false,
      screenshotAttachment: DEFAULT_SCREENSHOT_ATTACHMENT
    };
    deps.emitConfigChange(disabledConfig);
    await flushMicrotasks();
    expect(getPromptFromShadowDom()).toBeNull();
  });

  it('re-evaluates when language setting changes', async () => {
    const controls = document.createElement('div');
    controls.className = 'ytp-right-controls';
    document.body.appendChild(controls);
    controlTargetState.current = controls;
    let locale = 'en';
    getContentMessagesMock.mockImplementation(() =>
      Promise.resolve(
        locale === 'en'
          ? {
              videoPromptTitle: 'Clip video',
              videoControlBarNotePlaceholder: 'Add note',
              videoControlBarNoteAriaLabel: 'Add video note',
              videoControlBarAutoPauseLabel: 'Pause video while editing',
              videoControlBarScreenshotLabel: 'Capture current video frame'
            }
          : {
              videoPromptTitle: 'Clip video',
              videoControlBarNotePlaceholder: '添加备注',
              videoControlBarNoteAriaLabel: '添加视频备注',
              videoControlBarAutoPauseLabel: '自动暂停视频',
              videoControlBarScreenshotLabel: '捕捉当前视频截图'
            }
      )
    );

    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();
    const initialCalls = ensureVideoControlBarButtonMock.mock.calls.length;
    expect(ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0]?.texts).toEqual({
      notePlaceholder: 'Add note',
      noteAriaLabel: 'Add video note',
      autoPauseLabel: 'Pause video while editing',
      screenshotLabel: 'Capture current video frame'
    });

    locale = 'zh-CN';
    deps.triggerLanguageChange();
    await flushMicrotasks();
    expect(ensureVideoControlBarButtonMock.mock.calls.length).toBeGreaterThan(initialCalls);
    expect(ensureVideoControlBarButtonMock.mock.calls.at(-1)?.[0]?.texts).toEqual({
      notePlaceholder: '添加备注',
      noteAriaLabel: '添加视频备注',
      autoPauseLabel: '自动暂停视频',
      screenshotLabel: '捕捉当前视频截图'
    });
  });

  it('re-evaluates on YouTube navigation finish events', async () => {
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    await flushMicrotasks();
    const initialCalls = isValidVideoPlayPageMock.mock.calls.length;

    document.dispatchEvent(new Event('yt-navigate-finish'));
    await flushMicrotasks();

    expect(isValidVideoPlayPageMock.mock.calls.length).toBeGreaterThan(initialCalls);
  });

  it('replays Stitch runtime styles after async load on first prompt mount', async () => {
    const stitchDeferred = createDeferred<string>();
    loadExtensionStyleMock.mockImplementation((path: string) => {
      if (path === 'ui/stitch-runtime/styles/video.css') {
        return stitchDeferred.promise;
      }
      return Promise.resolve('');
    });

    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    const initPromise = module.initVideoPrompt();
    stitchDeferred.resolve('.stitch-ready{opacity:1;}');
    await initPromise;
    await flushMicrotasks();
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();

    const host = Array.from(document.body.children).find((element) =>
      element.shadowRoot?.querySelector('#aiob-video-floating-prompt')
    );
    const shadow = host?.shadowRoot ?? null;
    expect(shadow).toBeTruthy();
    expect(
      shadow?.querySelector('style[data-aiob-style-bridge="panel-video-style-pack"]')?.textContent
    ).toContain('.stitch-ready');
    expect(shadow?.querySelectorAll('[data-aiob-style-bridge]')).toHaveLength(1);
  });

  it('invalidates late prompt work before creating style ownership', async () => {
    const themeGate = createDeferred<null>();
    const disposals: boolean[] = [];
    const { panelStyleSheetManager } =
      await import('../../../src/content/shared/panels/styleSheetManager');
    vi.spyOn(panelStyleSheetManager, 'applyVideoStyles').mockImplementation((root) => ({
      ready: Promise.resolve({ status: 'ready' }),
      refresh: () => Promise.resolve({ status: 'ready' }),
      dispose: vi.fn(() => disposals.push(root.host.isConnected))
    }));
    const { createVideoPromptMountLifecycle } =
      await import('../../../src/content/video/videoPromptMountLifecycle');
    const getRuntimeTheme = vi.fn(() => themeGate.promise);
    const lifecycle = createVideoPromptMountLifecycle({
      getDocument: () => document,
      getWindow: () => window,
      getMessages: () => DEFAULT_RUNTIME_MESSAGES,
      getLabel: () => 'Clip video',
      getShortcut: () => 'Alt+V',
      getIconUrl: () => null,
      getRuntimeTheme,
      isPromptEnabled: () => true,
      isPromptSuppressed: () => false,
      isVideoSessionActive: () => false,
      setPromptSuppressed: vi.fn(),
      startVideoSession: vi.fn(),
      getStoredPromptPosition: () => Promise.resolve(null),
      saveStoredPromptPosition: () => Promise.resolve()
    });

    const mount = lifecycle.mountPrompt();
    await vi.waitFor(() => expect(getRuntimeTheme).toHaveBeenCalled());
    lifecycle.removePrompt();
    themeGate.resolve(null);
    await mount;
    lifecycle.removePrompt();

    expect(getPromptFromShadowDom()).toBeNull();
    expect(panelStyleSheetManager.applyVideoStyles).not.toHaveBeenCalled();
    expect(disposals).toEqual([]);
  });

  it('disposes style ownership when prompt rendering fails after attachment', async () => {
    const dispose = vi.fn();
    const { panelStyleSheetManager } =
      await import('../../../src/content/shared/panels/styleSheetManager');
    vi.spyOn(panelStyleSheetManager, 'applyVideoStyles').mockReturnValue({
      ready: Promise.resolve({ status: 'ready' }),
      refresh: () => Promise.resolve({ status: 'ready' }),
      dispose
    });
    const { createVideoPromptMountLifecycle } =
      await import('../../../src/content/video/videoPromptMountLifecycle');
    createPromptElementMock.mockImplementationOnce(() => {
      throw new Error('prompt render failed');
    });
    const lifecycle = createVideoPromptMountLifecycle({
      getDocument: () => document,
      getWindow: () => window,
      getMessages: () => DEFAULT_RUNTIME_MESSAGES,
      getLabel: () => 'Clip video',
      getShortcut: () => 'Alt+V',
      getIconUrl: () => null,
      getRuntimeTheme: () => Promise.resolve(null),
      isPromptEnabled: () => true,
      isPromptSuppressed: () => false,
      isVideoSessionActive: () => false,
      setPromptSuppressed: vi.fn(),
      startVideoSession: vi.fn(),
      getStoredPromptPosition: () => Promise.resolve(null),
      saveStoredPromptPosition: () => Promise.resolve()
    });

    await expect(lifecycle.mountPrompt()).rejects.toThrow('prompt render failed');
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(getPromptFromShadowDom()).toBeNull();
  });

  it('removes the connected host when drag setup fails after attachment', async () => {
    const attached: { root: ShadowRoot | null } = { root: null };
    const dispose = vi.fn(() => expect(attached.root?.host.isConnected).toBe(true));
    const { panelStyleSheetManager } =
      await import('../../../src/content/shared/panels/styleSheetManager');
    vi.spyOn(panelStyleSheetManager, 'applyVideoStyles').mockImplementation((root) => {
      attached.root = root;
      return {
        ready: Promise.resolve({ status: 'ready' }),
        refresh: () => Promise.resolve({ status: 'ready' }),
        dispose
      };
    });
    attachDragHandlersMock.mockImplementationOnce(() => {
      throw new Error('prompt drag setup failed');
    });
    const { createVideoPromptMountLifecycle } =
      await import('../../../src/content/video/videoPromptMountLifecycle');
    const lifecycle = createVideoPromptMountLifecycle({
      getDocument: () => document,
      getWindow: () => window,
      getMessages: () => DEFAULT_RUNTIME_MESSAGES,
      getLabel: () => 'Clip video',
      getShortcut: () => 'Alt+V',
      getIconUrl: () => null,
      getRuntimeTheme: () => Promise.resolve(null),
      isPromptEnabled: () => true,
      isPromptSuppressed: () => false,
      isVideoSessionActive: () => false,
      setPromptSuppressed: vi.fn(),
      startVideoSession: vi.fn(),
      getStoredPromptPosition: () => Promise.resolve(null),
      saveStoredPromptPosition: () => Promise.resolve()
    });

    await expect(lifecycle.mountPrompt()).rejects.toThrow('prompt drag setup failed');
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(attached.root?.host.isConnected).toBe(false);
    expect(getPromptFromShadowDom()).toBeNull();
  });

  it('tears down prompt DOM on pagehide and restores it on pageshow', async () => {
    const native = observePageTransitions();
    const handles: Array<
      StyleAttachmentHandle & {
        dispose: ReturnType<typeof vi.fn<StyleAttachmentHandle['dispose']>>;
      }
    > = [];
    const { panelStyleSheetManager } =
      await import('../../../src/content/shared/panels/styleSheetManager');
    vi.spyOn(panelStyleSheetManager, 'applyVideoStyles').mockImplementation((root) => {
      const handle: StyleAttachmentHandle & {
        dispose: ReturnType<typeof vi.fn<StyleAttachmentHandle['dispose']>>;
      } = {
        ready: Promise.resolve({ status: 'ready' }),
        refresh: () => Promise.resolve({ status: 'ready' }),
        dispose: vi.fn(() => expect(root.host.isConnected).toBe(true))
      };
      handles.push(handle);
      return handle;
    });
    const module = await loadPromptModule();
    currentTestUtils = module.__videoPromptTestUtils;
    const deps = createTestDependencies();
    currentTestUtils.setDependenciesForTests(deps);

    await module.initVideoPrompt();
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();
    expect(getPromptFromShadowDom()).not.toBeNull();

    native('pagehide', true);
    await flushMicrotasks();
    expect(getPromptFromShadowDom()).toBeNull();
    expect(handles[0]?.dispose).toHaveBeenCalledTimes(1);

    native('pageshow', true);
    observerCallbacks.forEach((callback) => callback());
    await flushMicrotasks();
    expect(getPromptFromShadowDom()).not.toBeNull();
    expect(handles).toHaveLength(2);
  });
});
