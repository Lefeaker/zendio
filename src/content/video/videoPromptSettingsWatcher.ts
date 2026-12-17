import type { VideoOptions } from '../../shared/types/options';
import type { VideoPromptDependencies } from './videoPromptDependencies';
import type { VideoControlBarPreferences } from './videoControlBarButton';
import {
  VIDEO_CONTROL_BAR_DEFAULT_PREFERENCES,
  VIDEO_PROMPT_DEFAULT_LABEL,
  VIDEO_PROMPT_DEFAULT_SHORTCUT
} from './videoPromptState';

export function resolvePromptLabel(value?: string): string {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : VIDEO_PROMPT_DEFAULT_LABEL;
}

export function resolvePromptShortcut(value?: string): string {
  const trimmed = value?.trim();
  const normalized = trimmed ? trimmed.toUpperCase() : '';
  return normalized.length > 0 ? normalized : VIDEO_PROMPT_DEFAULT_SHORTCUT;
}

export function matchesPromptShortcut(event: KeyboardEvent, promptShortcut: string): boolean {
  if (
    !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) ||
    event.repeat ||
    event.isComposing ||
    event.defaultPrevented ||
    event.getModifierState('AltGraph')
  )
    return false;
  if (
    event
      .composedPath()
      .some(
        (node) =>
          node instanceof HTMLElement &&
          (node.isContentEditable || node.matches('input, textarea, select, [role="textbox"]'))
      )
  )
    return false;
  const parts = promptShortcut
    .toLowerCase()
    .split('+')
    .map((part) => part.trim());
  const key = parts.pop();
  // Option on macOS changes event.key even when the physical shortcut is unchanged.
  if (
    !key ||
    !/^[a-z0-9]$/.test(key) ||
    !parts.length ||
    parts.some((part) => !['alt', 'ctrl', 'shift', 'meta'].includes(part)) ||
    event.altKey !== parts.includes('alt') ||
    event.ctrlKey !== parts.includes('ctrl') ||
    event.shiftKey !== parts.includes('shift') ||
    event.metaKey !== parts.includes('meta') ||
    (event.key.toLowerCase() !== key &&
      event.code.toLowerCase() !== (/^\d$/.test(key) ? 'digit' : 'key') + key)
  )
    return false;
  return true;
}

export function resolveControlBarPreferences(video?: VideoOptions): VideoControlBarPreferences {
  return {
    autoPauseEnabled:
      video?.controlBarAutoPause ?? VIDEO_CONTROL_BAR_DEFAULT_PREFERENCES.autoPauseEnabled,
    captureScreenshotEnabled:
      video?.controlBarScreenshot ?? VIDEO_CONTROL_BAR_DEFAULT_PREFERENCES.captureScreenshotEnabled
  };
}

export function startVideoConfigWatcher(
  videoRepo: Pick<VideoPromptDependencies['videoRepo'], 'onConfigChange'>,
  applyConfig: (config: VideoOptions) => void
): () => void {
  let active = true;
  const unsubscribe = videoRepo.onConfigChange((config) => {
    if (active) applyConfig(config);
  });
  return () => {
    if (!active) return;
    active = false;
    unsubscribe();
  };
}
