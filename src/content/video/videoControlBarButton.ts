import { detectVideoIdentity } from './utils';
import { DEFAULT_RUNTIME_MESSAGES } from '@i18n';
import { createVideoControlBarPopoverSurfaceContent } from '@content/stitch/runtimeSurfaceContent';
import { renderStitchRuntimeSurface } from '@content/stitch/runtimeSurfaceRenderer';
import { findVideoControlTarget } from './videoPromptObserver';
import { ensureVideoControlBarStyles } from './videoControlBarStyles';
import {
  CONTROL_POPOVER_CLASS,
  closeVideoControlBarPopovers,
  createVideoControlBarPopoverController,
  type VideoControlBarPopoverCloseReason
} from './videoControlBarPopoverController';
export type { VideoControlBarPopoverCloseReason } from './videoControlBarPopoverController';

const CONTROL_BUTTON_CLASS = 'aiob-video-control-bar-button';
type VideoControlBarPlatform = 'youtube' | 'bilibili' | 'generic';

export interface VideoControlBarPreferences {
  autoPauseEnabled: boolean;
  captureScreenshotEnabled: boolean;
}

export interface VideoControlBarNotePayload {
  comment: string;
  source: 'note-input';
}

export interface VideoControlBarButtonTexts {
  notePlaceholder: string;
  noteAriaLabel: string;
  autoPauseLabel: string;
  screenshotLabel: string;
}

export interface VideoControlBarButtonOptions {
  doc: Document;
  getUrl(): string;
  label: string;
  shortcut: string;
  texts?: VideoControlBarButtonTexts;
  getIconUrl?: () => string | null;
  preferences?: VideoControlBarPreferences;
  onPreferencesChange?: (preferences: VideoControlBarPreferences) => void;
  onPopoverOpen?: (preferences: VideoControlBarPreferences) => void;
  onPopoverDismiss?: (preferences: VideoControlBarPreferences) => void;
  onPopoverClose?: (
    reason: VideoControlBarPopoverCloseReason,
    preferences: VideoControlBarPreferences
  ) => void;
  getSubmitBlockReason?(): string | undefined;
  onPrimaryAction: (
    preferences: VideoControlBarPreferences,
    payload?: VideoControlBarNotePayload
  ) => boolean | PromiseLike<boolean>;
}

const DEFAULT_PREFERENCES: VideoControlBarPreferences = {
  autoPauseEnabled: true,
  captureScreenshotEnabled: true
};

const DEFAULT_CONTROL_BAR_TEXTS: VideoControlBarButtonTexts = {
  notePlaceholder: DEFAULT_RUNTIME_MESSAGES.videoControlBarNotePlaceholder,
  noteAriaLabel: DEFAULT_RUNTIME_MESSAGES.videoControlBarNoteAriaLabel,
  autoPauseLabel: DEFAULT_RUNTIME_MESSAGES.videoControlBarAutoPauseLabel,
  screenshotLabel: DEFAULT_RUNTIME_MESSAGES.videoControlBarScreenshotLabel
};

function resolvePlatform(url: string): VideoControlBarPlatform {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (hostname.includes('youtube.com') || hostname === 'youtu.be') {
      return 'youtube';
    }
    if (hostname.includes('bilibili.com')) {
      return 'bilibili';
    }
  } catch {
    return 'generic';
  }
  return 'generic';
}

function createControlBarButton(doc: Document): HTMLButtonElement {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = CONTROL_BUTTON_CLASS;
  button.dataset.aiobVideoControlBarButton = 'true';

  const icon = doc.createElement('span');
  icon.className = `${CONTROL_BUTTON_CLASS}__icon`;
  icon.textContent = 'AI';
  button.appendChild(icon);
  return button;
}

function resolvePreferences(
  preferences: VideoControlBarButtonOptions['preferences']
): VideoControlBarPreferences {
  return {
    autoPauseEnabled: preferences?.autoPauseEnabled ?? DEFAULT_PREFERENCES.autoPauseEnabled,
    captureScreenshotEnabled:
      preferences?.captureScreenshotEnabled ?? DEFAULT_PREFERENCES.captureScreenshotEnabled
  };
}

function resolveTexts(texts: VideoControlBarButtonOptions['texts']): VideoControlBarButtonTexts {
  return {
    notePlaceholder: texts?.notePlaceholder ?? DEFAULT_CONTROL_BAR_TEXTS.notePlaceholder,
    noteAriaLabel: texts?.noteAriaLabel ?? DEFAULT_CONTROL_BAR_TEXTS.noteAriaLabel,
    autoPauseLabel: texts?.autoPauseLabel ?? DEFAULT_CONTROL_BAR_TEXTS.autoPauseLabel,
    screenshotLabel: texts?.screenshotLabel ?? DEFAULT_CONTROL_BAR_TEXTS.screenshotLabel
  };
}

// The note belongs to the page, not to one popover instance. A click on
// the panel's confirmation button dismisses the popover before it can retry.
interface QuickNoteDraft {
  text: string;
  saving: boolean;
  revision: number;
  editor?: HTMLInputElement;
}
const pendingNotes = new WeakMap<Document, Map<string, QuickNoteDraft>>();

function noteOwner(url: string) {
  const { storageKey } = detectVideoIdentity(url);
  return storageKey ? new URL(url).origin + '/' + storageKey : url;
}

function queryRequired<T extends Element>(root: ParentNode, selector: string): T {
  const node = root.querySelector<T>(selector);
  if (!node) {
    throw new Error(`Missing Stitch runtime popover node: ${selector}`);
  }
  return node;
}

function openPopover(button: HTMLButtonElement, options: VideoControlBarButtonOptions): void {
  const doc = options.doc;
  const existing = doc.querySelector<HTMLElement>(`.${CONTROL_POPOVER_CLASS}`);
  if (existing) {
    closeVideoControlBarPopovers(doc, 'toggle-dismiss');
    return;
  }

  // A player and its button may survive several SPA navigations.
  const owner = noteOwner(options.getUrl());
  const drafts = pendingNotes.get(doc) ?? new Map<string, QuickNoteDraft>();
  pendingNotes.set(doc, drafts);
  const draft: QuickNoteDraft = drafts.get(owner) ?? { text: '', saving: false, revision: 0 };
  drafts.set(owner, draft);
  const discardEmptyDraft = () => {
    if (!draft.editor && !draft.saving && !draft.text && drafts.get(owner) === draft)
      drafts.delete(owner);
  };
  const navigation = new AbortController();
  let preferences = resolvePreferences(options.preferences);
  const texts = resolveTexts(options.texts);
  const popover = doc.createElement('div');
  popover.className = CONTROL_POPOVER_CLASS;
  popover.dataset.aiobVideoControlBarPopover = 'true';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', options.label);
  const popoverController = createVideoControlBarPopoverController({
    doc,
    button,
    popover,
    getPreferences: () => preferences,
    onPopoverDismiss: options.onPopoverDismiss,
    onPopoverClose: (reason, prefs) => {
      navigation.abort();
      draft.text = reason === 'submit' ? '' : noteInput.value;
      delete draft.editor;
      discardEmptyDraft();
      options.onPopoverClose?.(reason, prefs);
    }
  });

  const onToggle = (preference: keyof VideoControlBarPreferences, checked: boolean): void => {
    preferences = {
      ...preferences,
      [preference]: checked
    };
    options.onPreferencesChange?.(preferences);
  };

  const surface = renderStitchRuntimeSurface({
    surfaceId: 'video-control-bar-popover',
    appData: createVideoControlBarPopoverSurfaceContent({ texts, preferences }),
    actions: {
      'video-control-bar-popover:submit': () => {
        void submitNote();
      }
    }
  });
  for (const child of Array.from(surface.childNodes)) {
    popover.append(child);
  }

  const noteInput = queryRequired<HTMLInputElement>(
    popover,
    `.${CONTROL_POPOVER_CLASS}__note-input`
  );
  draft.editor = noteInput;
  noteInput.value = draft.text;
  noteInput.addEventListener('input', () => {
    draft.revision++;
  });
  noteInput.placeholder = texts.notePlaceholder;
  noteInput.setAttribute('aria-label', texts.noteAriaLabel);

  const autoPause = queryRequired<HTMLInputElement>(
    popover,
    '[data-preference="autoPauseEnabled"]'
  );
  autoPause.checked = preferences.autoPauseEnabled;
  autoPause.addEventListener('change', () => onToggle('autoPauseEnabled', autoPause.checked));

  const screenshot = queryRequired<HTMLInputElement>(
    popover,
    '[data-preference="captureScreenshotEnabled"]'
  );
  screenshot.checked = preferences.captureScreenshotEnabled;
  screenshot.addEventListener('change', () =>
    onToggle('captureScreenshotEnabled', screenshot.checked)
  );

  function checkOwner() {
    if (noteOwner(options.getUrl()) === owner) return true;
    popoverController.close('owner-removal');
    return false;
  }

  const view = doc.defaultView as (Window & { navigation?: EventTarget }) | null;
  const { signal } = navigation;
  view?.navigation?.addEventListener('currententrychange', checkOwner, { signal });
  view?.addEventListener('popstate', checkOwner, { signal });
  doc.addEventListener('yt-navigate-finish', checkOwner, { signal });
  doc.addEventListener('loadstart', checkOwner, { signal, capture: true });

  async function submitNote(): Promise<void> {
    if (signal.aborted || !checkOwner() || draft.saving) return;
    const reason = options.getSubmitBlockReason?.();
    if (reason) {
      noteInput.setCustomValidity(reason);
      noteInput.reportValidity();
      noteInput.setCustomValidity('');
      return;
    }
    const submitted = noteInput.value;
    const revision = draft.revision;
    draft.saving = true;
    try {
      const result = options.onPrimaryAction(preferences, {
        comment: submitted.trim(),
        source: 'note-input'
      });
      const saved = typeof result === 'boolean' ? result : await result;
      if (
        !saved ||
        draft.revision !== revision ||
        (draft.editor?.value ?? draft.text) !== submitted
      )
        return;
      if (draft.editor === noteInput) popoverController.close('submit');
      else {
        draft.text = '';
        if (draft.editor) draft.editor.value = '';
      }
    } catch (error) {
      console.warn('[VideoControlBarButton] Primary action failed:', error);
    } finally {
      draft.saving = false;
      discardEmptyDraft();
    }
  }

  noteInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.repeat) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void submitNote();
  });

  (doc.body ?? doc.documentElement).appendChild(popover);
  popoverController.trackPosition();
  options.onPopoverOpen?.(preferences);
  if (preferences.autoPauseEnabled) {
    noteInput.focus({ preventScroll: true });
  }
}

function updateButton(button: HTMLButtonElement, options: VideoControlBarButtonOptions): void {
  const platform = resolvePlatform(options.getUrl());
  button.classList.toggle(`${CONTROL_BUTTON_CLASS}--youtube`, platform === 'youtube');
  button.classList.toggle(`${CONTROL_BUTTON_CLASS}--bilibili`, platform === 'bilibili');
  button.setAttribute('aria-label', options.label);
  button.title = options.shortcut ? `${options.label} - ${options.shortcut}` : options.label;
  button.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    openPopover(button, options);
  };

  const icon = button.querySelector<HTMLElement>(`.${CONTROL_BUTTON_CLASS}__icon`);
  if (!icon) {
    return;
  }
  try {
    const iconUrl = options.getIconUrl?.();
    if (iconUrl) {
      icon.style.backgroundImage = `url("${iconUrl}")`;
      icon.textContent = '';
      return;
    }
  } catch {
    // Keep the text fallback.
  }
  icon.style.backgroundImage = '';
  icon.textContent = 'AI';
}

export function ensureVideoControlBarButton(options: VideoControlBarButtonOptions): boolean {
  const target = findVideoControlTarget(options.doc, options.getUrl());
  if (!target) {
    removeVideoControlBarButton(options.doc);
    return false;
  }

  ensureVideoControlBarStyles(options.doc);

  let button = options.doc.querySelector<HTMLButtonElement>(
    `.${CONTROL_BUTTON_CLASS}[data-aiob-video-control-bar-button="true"]`
  );
  if (button && button.parentElement !== target) {
    closeVideoControlBarPopovers(options.doc, 'owner-removal');
    button.remove();
    button = null;
  }
  if (!button) {
    button = createControlBarButton(options.doc);
    target.insertBefore(button, target.firstChild);
    options.doc.dispatchEvent(new Event('aiob-video-control-change'));
  }

  updateButton(button, options);
  return true;
}

export function removeVideoControlBarButton(doc: Document): void {
  closeVideoControlBarPopovers(doc, 'owner-removal');
  doc
    .querySelectorAll(`.${CONTROL_BUTTON_CLASS}[data-aiob-video-control-bar-button="true"]`)
    .forEach((button) => button.remove());
}
