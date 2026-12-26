/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/content/video/video-control-bar.css?inline', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  return {
    default: fs.readFileSync(
      path.resolve(process.cwd(), 'src/content/video/video-control-bar.css'),
      'utf8'
    )
  };
});

import {
  ensureVideoControlBarButton,
  removeVideoControlBarButton
} from '@content/video/videoControlBarButton';
import { toControlBarCaptureOptions } from '@content/video/videoPromptControlBarAdapter';
import { createVideoPromptControlTargetLifecycle } from '@content/video/videoPromptControlTargetLifecycle';
import type { RuntimeSurfaceRenderOptions } from '@content/stitch/runtimeSurfaceRenderer';

const CUSTOM_CONTROL_BAR_TEXTS = {
  notePlaceholder: 'Write a marker',
  noteAriaLabel: 'Write a video marker',
  autoPauseLabel: 'Pause while typing',
  screenshotLabel: 'Grab the current frame'
};

function queryRequired<T extends Element>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}

function clickControlBarButton(): void {
  queryRequired<HTMLButtonElement>('.aiob-video-control-bar-button').click();
}

function getControlBarButton(): HTMLButtonElement {
  return queryRequired<HTMLButtonElement>('[data-aiob-video-control-bar-button="true"]');
}

function getPopoverNoteInput(): { popover: HTMLElement; input: HTMLInputElement } {
  const popover = queryRequired<HTMLElement>('.aiob-video-control-bar-popover');
  return {
    popover,
    input: queryRequired<HTMLInputElement>('.aiob-video-control-bar-popover__note-input', popover)
  };
}

function createMockPopoverSurfaceRoot(texts = CUSTOM_CONTROL_BAR_TEXTS): HTMLElement {
  const root = document.createElement('section');

  const noteInput = document.createElement('input');
  noteInput.type = 'text';
  noteInput.className = 'aiob-video-control-bar-popover__note-input';
  noteInput.dataset.aiobVideoControlBarNoteInput = 'true';

  const autoPause = document.createElement('label');
  autoPause.className = 'aiob-video-control-bar-popover__option';
  const autoPauseInput = document.createElement('input');
  autoPauseInput.type = 'checkbox';
  autoPauseInput.dataset.preference = 'autoPauseEnabled';
  autoPause.append(autoPauseInput, document.createElement('span'));
  autoPause.lastElementChild!.textContent = texts.autoPauseLabel;

  const screenshot = document.createElement('label');
  screenshot.className = 'aiob-video-control-bar-popover__option';
  const screenshotInput = document.createElement('input');
  screenshotInput.type = 'checkbox';
  screenshotInput.dataset.preference = 'captureScreenshotEnabled';
  screenshot.append(screenshotInput, document.createElement('span'));
  screenshot.lastElementChild!.textContent = texts.screenshotLabel;

  root.append(noteInput, autoPause, screenshot);
  return root;
}

function mountYoutubeControls(): HTMLElement {
  document.body.innerHTML = '<div class="ytp-right-controls"></div>';
  return queryRequired<HTMLElement>('.ytp-right-controls');
}

function mountBilibiliControls(): HTMLElement {
  document.body.innerHTML =
    '<div class="bpx-player-control-bottom-right"><button>existing</button></div>';
  return queryRequired<HTMLElement>('.bpx-player-control-bottom-right');
}

type MockRectInit = {
  left: number;
  top: number;
  width: number;
  height: number;
};

// M01 freezes jsdom geometry with explicit rect mocks and exact px assertions.
// Browser-level geometry tolerance stays in later browser milestones at <= 1px.
function mockBoundingClientRect(element: Element, rect: MockRectInit): void {
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      right,
      bottom,
      width: rect.width,
      height: rect.height,
      toJSON: () => ({
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        right,
        bottom,
        width: rect.width,
        height: rect.height
      })
    })
  });
}

function mockPopoverOffsetHeight(height: number): () => void {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const getOffsetHeight = function (this: HTMLElement): number {
    if (this.classList.contains('aiob-video-control-bar-popover')) {
      return height;
    }
    return 0;
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: getOffsetHeight
  });
  return () => {
    if (original) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', original);
      return;
    }
    Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
  };
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: height
  });
}

function mountControlledVideo(initiallyPaused: boolean): {
  video: HTMLVideoElement;
  pauseSpy: ReturnType<typeof vi.fn>;
  playSpy: ReturnType<typeof vi.fn>;
  setPaused: (value: boolean) => void;
} {
  const video = document.createElement('video');
  let paused = initiallyPaused;
  Object.defineProperty(video, 'paused', {
    get: () => paused,
    configurable: true
  });
  const pauseSpy = vi.fn(() => {
    paused = true;
  });
  const playSpy = vi.fn(() => {
    paused = false;
    return Promise.resolve();
  });
  Object.defineProperty(video, 'pause', {
    value: pauseSpy,
    configurable: true
  });
  Object.defineProperty(video, 'play', {
    value: playSpy,
    configurable: true
  });
  document.body.appendChild(video);
  return {
    video,
    pauseSpy,
    playSpy,
    setPaused: (value: boolean): void => {
      paused = value;
    }
  };
}

function mountControlTargetLifecycle(
  preferences = {
    autoPauseEnabled: true,
    captureScreenshotEnabled: true
  }
): ReturnType<typeof createVideoPromptControlTargetLifecycle> {
  mountYoutubeControls();
  return createVideoPromptControlTargetLifecycle({
    getDocument: () => document,
    getWindow: () => window,
    getUrl: () => 'https://www.youtube.com/watch?v=abc123',
    getLabel: () => '开启视频笔记',
    getShortcut: () => '',
    getTexts: () => ({
      notePlaceholder: 'Add note',
      noteAriaLabel: 'Add video note',
      autoPauseLabel: 'Pause video while editing',
      screenshotLabel: 'Capture current video frame'
    }),
    getPreferences: () => preferences,
    setPreferences: vi.fn(),
    getIconUrl: () => null,
    onPrimaryAction: vi.fn(),
    onTargetObserved: vi.fn(),
    incrementSyncCount: vi.fn()
  });
}

describe('ensureVideoControlBarButton', () => {
  beforeEach(() => {
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    vi.restoreAllMocks();
    setViewportSize(1024, 768);
  });

  it('opens a note-input popover without the legacy title or add button', () => {
    mountYoutubeControls();
    const onPrimaryAction = vi.fn();
    const onPopoverOpen = vi.fn();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPopoverOpen,
      onPrimaryAction
    });

    clickControlBarButton();

    const { popover, input } = getPopoverNoteInput();
    expect(popover).toBeTruthy();
    expect(popover?.textContent).not.toContain('开启视频笔记');
    expect(popover?.textContent).not.toContain('添加视频笔记');
    expect(input).toBe(document.activeElement);
    expect(onPopoverOpen).toHaveBeenCalledWith({
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });
    expect(document.querySelectorAll('#aiob-video-control-bar-button-style')).toHaveLength(1);
  });

  it('renders provided runtime texts in the popover input and toggles', () => {
    mountYoutubeControls();
    const options = {
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      texts: CUSTOM_CONTROL_BAR_TEXTS,
      onPrimaryAction: vi.fn()
    } as unknown as Parameters<typeof ensureVideoControlBarButton>[0];

    ensureVideoControlBarButton(options);
    clickControlBarButton();

    const { popover, input } = getPopoverNoteInput();
    const labels = Array.from(popover.querySelectorAll('label')).map((label) =>
      label.textContent?.trim()
    );

    expect(input.placeholder).toBe(CUSTOM_CONTROL_BAR_TEXTS.notePlaceholder);
    expect(input.getAttribute('aria-label')).toBe(CUSTOM_CONTROL_BAR_TEXTS.noteAriaLabel);
    expect(labels).toEqual([
      CUSTOM_CONTROL_BAR_TEXTS.autoPauseLabel,
      CUSTOM_CONTROL_BAR_TEXTS.screenshotLabel
    ]);
  });

  it('falls back to default runtime texts when texts are omitted', () => {
    mountYoutubeControls();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    clickControlBarButton();

    const { popover, input } = getPopoverNoteInput();
    const labels = Array.from(popover.querySelectorAll('label')).map((label) =>
      label.textContent?.trim()
    );

    expect(input.placeholder).toBe('Add note');
    expect(input.getAttribute('aria-label')).toBe('Add video note');
    expect(labels).toEqual(['Pause video while editing', 'Capture current video frame']);
  });

  it('renders the popover inner content through the Stitch runtime surface and binds returned nodes', async () => {
    mountYoutubeControls();
    const onPrimaryAction = vi.fn(() => true);
    const onPreferencesChange = vi.fn();
    const renderStitchRuntimeSurface = vi.fn(
      (_options: RuntimeSurfaceRenderOptions): HTMLElement => createMockPopoverSurfaceRoot()
    );

    vi.resetModules();
    vi.doMock('@content/stitch/runtimeSurfaceRenderer', () => ({
      renderStitchRuntimeSurface
    }));

    try {
      const { ensureVideoControlBarButton: ensureVideoControlBarButtonWithSurface } =
        await import('@content/video/videoControlBarButton');

      ensureVideoControlBarButtonWithSurface({
        doc: document,
        getUrl: () => 'https://www.youtube.com/watch?v=abc123',
        label: '开启视频笔记',
        shortcut: '',
        texts: CUSTOM_CONTROL_BAR_TEXTS,
        preferences: {
          autoPauseEnabled: false,
          captureScreenshotEnabled: true
        },
        onPreferencesChange,
        onPrimaryAction
      });

      clickControlBarButton();

      expect(renderStitchRuntimeSurface).toHaveBeenCalledTimes(1);
      expect(renderStitchRuntimeSurface).toHaveBeenCalledWith(
        expect.objectContaining({
          surfaceId: 'video-control-bar-popover'
        })
      );
      const surfaceCall = renderStitchRuntimeSurface.mock.calls[0]?.[0];
      expect(surfaceCall?.appData).toHaveProperty('videoControlBarPopover');

      const { popover, input } = getPopoverNoteInput();
      const autoPauseCheckbox = queryRequired<HTMLInputElement>(
        '[data-preference="autoPauseEnabled"]',
        popover
      );
      const screenshotCheckbox = queryRequired<HTMLInputElement>(
        '[data-preference="captureScreenshotEnabled"]',
        popover
      );

      expect(input.placeholder).toBe(CUSTOM_CONTROL_BAR_TEXTS.notePlaceholder);
      expect(input.getAttribute('aria-label')).toBe(CUSTOM_CONTROL_BAR_TEXTS.noteAriaLabel);
      expect(autoPauseCheckbox.checked).toBe(false);
      expect(screenshotCheckbox.checked).toBe(true);

      autoPauseCheckbox.checked = true;
      autoPauseCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
      expect(onPreferencesChange).toHaveBeenCalledWith({
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      });

      input.value = 'surface note';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      expect(onPrimaryAction).toHaveBeenCalledWith(
        {
          autoPauseEnabled: true,
          captureScreenshotEnabled: true
        },
        {
          comment: 'surface note',
          source: 'note-input'
        }
      );
    } finally {
      vi.doUnmock('@content/stitch/runtimeSurfaceRenderer');
      vi.resetModules();
    }
  });

  it('keeps the YouTube button as the target first child with current button geometry', () => {
    const target = mountYoutubeControls();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    const button = getControlBarButton();
    const style = window.getComputedStyle(button);

    expect(button.parentElement).toBe(target);
    expect(target.firstElementChild).toBe(button);
    expect(button.dataset.aiobVideoControlBarButton).toBe('true');
    expect(button.classList.contains('aiob-video-control-bar-button')).toBe(true);
    expect(button.classList.contains('aiob-video-control-bar-button--youtube')).toBe(true);
    expect(button.classList.contains('aiob-video-control-bar-button--bilibili')).toBe(false);
    expect(style.width).toBe('31px');
    expect(style.height).toBe('31px');
    expect(style.minWidth).toBe('31px');
    expect(style.marginLeft).toBe('8px');
    expect(style.marginRight).toBe('8px');
  });

  it('reclaims a moved button back into the YouTube target and closes its popover', () => {
    const target = mountYoutubeControls();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    clickControlBarButton();
    const strayOwner = document.createElement('div');
    strayOwner.className = 'stray-owner';
    document.body.appendChild(strayOwner);
    strayOwner.appendChild(getControlBarButton());

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    const reclaimed = getControlBarButton();
    expect(document.querySelector('[data-aiob-video-control-bar-popover="true"]')).toBeNull();
    expect(document.querySelectorAll('[data-aiob-video-control-bar-button="true"]')).toHaveLength(
      1
    );
    expect(reclaimed.parentElement).toBe(target);
    expect(target.firstElementChild).toBe(reclaimed);
  });

  it('keeps the Bilibili button as the target first child with current platform geometry', () => {
    const target = mountBilibiliControls();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.bilibili.com/video/BV1abc/',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    const button = getControlBarButton();
    const style = window.getComputedStyle(button);

    expect(button.parentElement).toBe(target);
    expect(target.firstElementChild).toBe(button);
    expect(button.dataset.aiobVideoControlBarButton).toBe('true');
    expect(button.classList.contains('aiob-video-control-bar-button--bilibili')).toBe(true);
    expect(button.classList.contains('aiob-video-control-bar-button--youtube')).toBe(false);
    expect(style.width).toBe('25px');
    expect(style.height).toBe('25px');
    expect(style.minWidth).toBe('25px');
    expect(style.marginLeft).toBe('6px');
    expect(style.marginRight).toBe('6px');
    expect(style.transform.replace(/\s+/g, '')).toBe('translateY(-4px)');
  });

  it('keeps the current popover width, data attributes, order, and left clamp contract', () => {
    mountYoutubeControls();
    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    const button = getControlBarButton();
    mockBoundingClientRect(button, {
      left: 4,
      top: 180,
      width: 31,
      height: 31
    });
    setViewportSize(360, 300);
    const restoreOffsetHeight = mockPopoverOffsetHeight(96);

    try {
      clickControlBarButton();
    } finally {
      restoreOffsetHeight();
    }

    const { popover, input } = getPopoverNoteInput();
    const popoverStyle = window.getComputedStyle(popover);
    const checkboxPreferences = Array.from(
      popover.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).map((checkbox) => checkbox.dataset.preference);

    expect(popover.dataset.aiobVideoControlBarPopover).toBe('true');
    expect(input.dataset.aiobVideoControlBarNoteInput).toBe('true');
    expect(popover.children[0]).toBe(input);
    expect(checkboxPreferences).toEqual(['autoPauseEnabled', 'captureScreenshotEnabled']);
    expect(popoverStyle.width).toBe('332px');
    expect(popover.style.left).toBe('8px');
    expect(popover.style.top).toBe('72px');
  });

  it('keeps the current popover right-edge clamp and below-button fallback contract', () => {
    mountYoutubeControls();
    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    const button = getControlBarButton();
    mockBoundingClientRect(button, {
      left: 320,
      top: 40,
      width: 31,
      height: 31
    });
    setViewportSize(360, 300);
    const restoreOffsetHeight = mockPopoverOffsetHeight(96);

    try {
      clickControlBarButton();
    } finally {
      restoreOffsetHeight();
    }

    const popover = queryRequired<HTMLElement>('[data-aiob-video-control-bar-popover="true"]');
    expect(popover.style.left).toBe('20px');
    expect(popover.style.top).toBe('83px');
  });

  it('captures the typed note once from the inline Enter button', () => {
    mountYoutubeControls();
    const onPrimaryAction = vi.fn(() => true);
    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: { autoPauseEnabled: false, captureScreenshotEnabled: true },
      onPrimaryAction
    });
    clickControlBarButton();
    const { popover, input } = getPopoverNoteInput();
    input.value = '  记录这个时间点  ';
    queryRequired<HTMLButtonElement>('button', popover).click();
    expect(onPrimaryAction).toHaveBeenCalledTimes(1);
    expect(onPrimaryAction).toHaveBeenCalledWith(
      { autoPauseEnabled: false, captureScreenshotEnabled: true },
      { comment: '记录这个时间点', source: 'note-input' }
    );
    expect(popover.isConnected).toBe(false);
  });

  it('submits the typed note on Enter with current preferences', () => {
    mountYoutubeControls();
    const onPrimaryAction = vi.fn(() => true);
    const hostKeydown = vi.fn();
    document.addEventListener('keydown', hostKeydown);

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: false
      },
      onPrimaryAction
    });

    clickControlBarButton();
    const { input } = getPopoverNoteInput();
    input.value = 'important timestamp';
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault');
    input.dispatchEvent(event);

    expect(preventDefaultSpy).toHaveBeenCalled();
    expect(hostKeydown).not.toHaveBeenCalled();
    expect(onPrimaryAction).toHaveBeenCalledWith(
      {
        autoPauseEnabled: true,
        captureScreenshotEnabled: false
      },
      {
        comment: 'important timestamp',
        source: 'note-input'
      }
    );
    expect(document.querySelector('.aiob-video-control-bar-popover')).toBeNull();

    document.removeEventListener('keydown', hostKeydown);
  });

  it('keeps failed submissions and newer edits while one save is in flight', async () => {
    mountYoutubeControls();
    let finish!: (ok: boolean) => void;
    const save = new Promise<boolean>((r) => {
      finish = r;
    });
    const submit = vi.fn(() => save).mockResolvedValueOnce(false);
    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=delayed',
      label: 'Note',
      shortcut: '',
      onPrimaryAction: submit
    });
    clickControlBarButton();
    const { input, popover } = getPopoverNoteInput();
    const enter = () =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.value = 'original';
    enter();
    await Promise.resolve();
    expect(input.value).toBe('original');
    expect(popover.isConnected).toBe(true);
    enter();
    enter();
    expect(submit).toHaveBeenCalledTimes(2);
    input.value = 'newer';
    input.dispatchEvent(new Event('input'));
    finish(true);
    await save;
    expect(popover.isConnected).toBe(true);
    expect(input.value).toBe('newer');
    enter();
    await Promise.resolve();
    expect(popover.isConnected).toBe(false);
  });

  it('rechecks the live owner before submit even if navigation emitted no event', () => {
    mountYoutubeControls();
    const first = 'https://www.youtube.com/watch?v=first';
    let url = first;
    const submit = vi.fn(() => true);
    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => url,
      label: 'Note',
      shortcut: '',
      onPrimaryAction: submit
    });
    clickControlBarButton();
    const { input } = getPopoverNoteInput();
    input.value = 'keep A';
    url = 'https://www.youtube.com/watch?v=second';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(submit).not.toHaveBeenCalled();
    expect(input.isConnected).toBe(false);
    clickControlBarButton();
    const second = getPopoverNoteInput().input;
    expect(second.value).toBe('');
    second.value = 'keep B';
    url = first;
    window.dispatchEvent(new PopStateEvent('popstate'));
    clickControlBarButton();
    expect(getPopoverNoteInput().input.value).toBe('keep A');
    removeVideoControlBarButton(document);
  });

  it('retains a dismissed pending note within the same BV but never shares it with another video', async () => {
    mountYoutubeControls();
    let done!: (ok: boolean) => void;
    const result = new Promise<boolean>((resolve) => {
      done = resolve;
    });
    const open = (url: string) => {
      document.body.innerHTML =
        '<div class="bpx-player-container"><div class="bpx-player-control-bottom-right"></div></div>';
      ensureVideoControlBarButton({
        doc: document,
        getUrl: () => url,
        label: 'Note',
        shortcut: '',
        onPrimaryAction: () => result
      });
      clickControlBarButton();
      return getPopoverNoteInput().input;
    };
    const original = 'https://www.bilibili.com/video/BV1xx411c7mD';
    const field = open(original + '?p=2');
    field.value = 'uncommitted';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    const reopened = open(original + '?p=3');
    expect(reopened.value).toBe('uncommitted');
    reopened.value = 'later edit';
    reopened.dispatchEvent(new Event('input'));
    done(true);
    await result;
    expect(reopened.value).toBe('later edit');
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(open('https://www.bilibili.com/video/BV1xx411c7mE?p=2').value).toBe('');
  });

  it('keeps ordinary note input keys from reaching host page shortcuts', () => {
    mountYoutubeControls();
    const hostKeydown = vi.fn();
    const hostKeyup = vi.fn();
    const hostKeypress = vi.fn();
    document.addEventListener('keydown', hostKeydown);
    document.addEventListener('keyup', hostKeyup);
    document.addEventListener('keypress', hostKeypress);

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    clickControlBarButton();
    const { input } = getPopoverNoteInput();

    for (const key of ['l', ' ', 'm']) {
      input.value = key;
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
      input.dispatchEvent(new KeyboardEvent('keypress', { key, bubbles: true, composed: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, composed: true }));
    }

    expect(hostKeydown).not.toHaveBeenCalled();
    expect(hostKeypress).not.toHaveBeenCalled();
    expect(hostKeyup).not.toHaveBeenCalled();
    expect(input.value).toBe('m');

    document.removeEventListener('keydown', hostKeydown);
    document.removeEventListener('keyup', hostKeyup);
    document.removeEventListener('keypress', hostKeypress);
  });

  it('keeps ordinary note input keys from reaching later capture listeners', () => {
    mountYoutubeControls();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    clickControlBarButton();
    const hostCaptureKeydown = vi.fn();
    const hostCaptureKeyup = vi.fn();
    const hostCaptureKeypress = vi.fn();
    document.addEventListener('keydown', hostCaptureKeydown, true);
    document.addEventListener('keyup', hostCaptureKeyup, true);
    document.addEventListener('keypress', hostCaptureKeypress, true);
    const { input } = getPopoverNoteInput();

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, composed: true }));
    input.dispatchEvent(new KeyboardEvent('keypress', { key: 'l', bubbles: true, composed: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'l', bubbles: true, composed: true }));

    expect(hostCaptureKeydown).not.toHaveBeenCalled();
    expect(hostCaptureKeypress).not.toHaveBeenCalled();
    expect(hostCaptureKeyup).not.toHaveBeenCalled();

    document.removeEventListener('keydown', hostCaptureKeydown, true);
    document.removeEventListener('keyup', hostCaptureKeyup, true);
    document.removeEventListener('keypress', hostCaptureKeypress, true);
  });

  it('keeps popover Escape from reaching host page shortcuts', () => {
    mountYoutubeControls();
    const hostKeydown = vi.fn();
    const hostKeyup = vi.fn();
    const hostKeypress = vi.fn();
    document.addEventListener('keydown', hostKeydown);
    document.addEventListener('keyup', hostKeyup);
    document.addEventListener('keypress', hostKeypress);
    const onPrimaryAction = vi.fn();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction
    });

    clickControlBarButton();
    const { input } = getPopoverNoteInput();
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      composed: true
    });
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault');

    input.dispatchEvent(event);
    input.dispatchEvent(
      new KeyboardEvent('keypress', { key: 'Escape', bubbles: true, composed: true })
    );
    input.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Escape', bubbles: true, composed: true })
    );

    expect(preventDefaultSpy).toHaveBeenCalled();
    expect(onPrimaryAction).not.toHaveBeenCalled();
    expect(hostKeydown).not.toHaveBeenCalled();
    expect(hostKeypress).not.toHaveBeenCalled();
    expect(hostKeyup).not.toHaveBeenCalled();
    expect(document.querySelector('.aiob-video-control-bar-popover')).toBeNull();

    document.removeEventListener('keydown', hostKeydown);
    document.removeEventListener('keyup', hostKeyup);
    document.removeEventListener('keypress', hostKeypress);
  });

  it('keeps popover Escape from reaching later capture listeners', () => {
    mountYoutubeControls();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPrimaryAction: vi.fn()
    });

    clickControlBarButton();
    const hostCaptureKeydown = vi.fn();
    const hostCaptureKeyup = vi.fn();
    const hostCaptureKeypress = vi.fn();
    document.addEventListener('keydown', hostCaptureKeydown, true);
    document.addEventListener('keyup', hostCaptureKeyup, true);
    document.addEventListener('keypress', hostCaptureKeypress, true);
    const { input } = getPopoverNoteInput();

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })
    );
    input.dispatchEvent(
      new KeyboardEvent('keypress', { key: 'Escape', bubbles: true, composed: true })
    );
    input.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Escape', bubbles: true, composed: true })
    );

    expect(hostCaptureKeydown).not.toHaveBeenCalled();
    expect(hostCaptureKeypress).not.toHaveBeenCalled();
    expect(hostCaptureKeyup).not.toHaveBeenCalled();

    document.removeEventListener('keydown', hostCaptureKeydown, true);
    document.removeEventListener('keyup', hostCaptureKeyup, true);
    document.removeEventListener('keypress', hostCaptureKeypress, true);
  });

  it('dismisses the popover on outside click and notifies the host with current preferences', () => {
    mountYoutubeControls();
    const onPrimaryAction = vi.fn();
    const onPopoverDismiss = vi.fn();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPopoverDismiss,
      onPrimaryAction
    });

    clickControlBarButton();
    expect(document.querySelector('.aiob-video-control-bar-popover')).toBeTruthy();

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));

    expect(document.querySelector('.aiob-video-control-bar-popover')).toBeNull();
    expect(onPopoverDismiss).toHaveBeenCalledWith({
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });
    expect(onPrimaryAction).not.toHaveBeenCalled();
  });

  it('notifies dismiss and removes the outside pointer listener when the button toggles the popover closed', () => {
    mountYoutubeControls();
    const onPrimaryAction = vi.fn();
    const onPopoverDismiss = vi.fn();

    ensureVideoControlBarButton({
      doc: document,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      label: '开启视频笔记',
      shortcut: '',
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      onPopoverDismiss,
      onPrimaryAction
    });

    const button = queryRequired<HTMLButtonElement>('.aiob-video-control-bar-button');
    button.click();
    button.click();

    expect(document.querySelector('.aiob-video-control-bar-popover')).toBeNull();
    expect(onPopoverDismiss).toHaveBeenCalledTimes(1);
    expect(onPopoverDismiss).toHaveBeenCalledWith({
      autoPauseEnabled: true,
      captureScreenshotEnabled: true
    });

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));

    expect(onPopoverDismiss).toHaveBeenCalledTimes(1);
    expect(onPrimaryAction).not.toHaveBeenCalled();
  });

  it('restores playback on outside dismiss only when the popover paused a playing video', () => {
    const lifecycle = mountControlTargetLifecycle();
    const { pauseSpy, playSpy } = mountControlledVideo(false);

    lifecycle.syncButton();
    clickControlBarButton();

    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).not.toHaveBeenCalled();

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));

    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('restores playback when the control-bar button toggles an open popover closed', () => {
    const lifecycle = mountControlTargetLifecycle();
    const { video, pauseSpy, playSpy, setPaused } = mountControlledVideo(false);

    lifecycle.syncButton();
    const button = queryRequired<HTMLButtonElement>('.aiob-video-control-bar-button');
    button.click();
    button.click();

    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(1);

    setPaused(false);
    video.dispatchEvent(new Event('play'));

    expect(pauseSpy).toHaveBeenCalledTimes(1);
  });

  it('does not resume an initially paused video after outside dismiss', () => {
    const lifecycle = mountControlTargetLifecycle();
    const { pauseSpy, playSpy } = mountControlledVideo(true);

    lifecycle.syncButton();
    clickControlBarButton();
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));

    expect(pauseSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();
  });

  it('re-pauses synthetic playback while the popover lease is active', () => {
    const lifecycle = mountControlTargetLifecycle();
    const { video, pauseSpy, setPaused } = mountControlledVideo(false);

    lifecycle.syncButton();
    clickControlBarButton();
    setPaused(false);
    video.dispatchEvent(new Event('play'));

    expect(pauseSpy).toHaveBeenCalledTimes(2);

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  });

  it('restores playback after submitting a popover note when auto pause paused playback', () => {
    const onPrimaryAction = vi.fn(() => true);
    mountYoutubeControls();
    const lifecycle = createVideoPromptControlTargetLifecycle({
      getDocument: () => document,
      getWindow: () => window,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      getLabel: () => '开启视频笔记',
      getShortcut: () => '',
      getTexts: () => ({
        notePlaceholder: 'Add note',
        noteAriaLabel: 'Add video note',
        autoPauseLabel: 'Pause video while editing',
        screenshotLabel: 'Capture current video frame'
      }),
      getPreferences: () => ({
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      }),
      setPreferences: vi.fn(),
      getIconUrl: () => null,
      onPrimaryAction,
      onTargetObserved: vi.fn(),
      incrementSyncCount: vi.fn()
    });
    const { pauseSpy, playSpy } = mountControlledVideo(false);

    lifecycle.syncButton();
    clickControlBarButton();
    const input = queryRequired<HTMLInputElement>(
      '[data-aiob-video-control-bar-note-input="true"]'
    );
    input.value = 'submit note';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(onPrimaryAction).toHaveBeenCalledWith(
      {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      },
      {
        comment: 'submit note',
        source: 'note-input'
      }
    );
    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the popover playback lease active until an async primary action settles', async () => {
    let resolvePrimaryAction = (): void => {
      throw new Error('primary action promise was not initialized');
    };
    const primaryActionPromise = new Promise<boolean>((resolve) => {
      resolvePrimaryAction = () => resolve(true);
    });
    const onPrimaryAction = vi.fn(() => primaryActionPromise);
    mountYoutubeControls();
    const lifecycle = createVideoPromptControlTargetLifecycle({
      getDocument: () => document,
      getWindow: () => window,
      getUrl: () => 'https://www.youtube.com/watch?v=abc123',
      getLabel: () => '开启视频笔记',
      getShortcut: () => '',
      getTexts: () => ({
        notePlaceholder: 'Add note',
        noteAriaLabel: 'Add video note',
        autoPauseLabel: 'Pause video while editing',
        screenshotLabel: 'Capture current video frame'
      }),
      getPreferences: () => ({
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      }),
      setPreferences: vi.fn(),
      getIconUrl: () => null,
      onPrimaryAction,
      onTargetObserved: vi.fn(),
      incrementSyncCount: vi.fn()
    });
    const { video, pauseSpy, playSpy, setPaused } = mountControlledVideo(false);

    lifecycle.syncButton();
    clickControlBarButton();
    const input = document.querySelector<HTMLInputElement>(
      '[data-aiob-video-control-bar-note-input="true"]'
    );
    if (!input) {
      throw new Error('control-bar popover did not open');
    }
    input.value = 'submit note';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    setPaused(false);
    video.dispatchEvent(new Event('play'));

    expect(pauseSpy).toHaveBeenCalledTimes(2);
    expect(playSpy).not.toHaveBeenCalled();

    resolvePrimaryAction();
    await primaryActionPromise;
    await Promise.resolve();

    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('does not pause or resume while auto pause is disabled', () => {
    const lifecycle = mountControlTargetLifecycle({
      autoPauseEnabled: false,
      captureScreenshotEnabled: true
    });
    const { pauseSpy, playSpy } = mountControlledVideo(false);

    lifecycle.syncButton();
    clickControlBarButton();
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));

    expect(pauseSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();
  });

  it('does not ask the video session to resume playback for submitted control-bar notes', () => {
    expect(
      toControlBarCaptureOptions(
        {
          autoPauseEnabled: true,
          captureScreenshotEnabled: false
        },
        {
          comment: 'note',
          source: 'note-input'
        }
      )
    ).toEqual({
      comment: 'note',
      pauseVideo: false,
      captureScreenshot: false,
      beginEditing: false,
      resumePlayback: false,
      collapseAfterCapture: true
    });
  });
});
