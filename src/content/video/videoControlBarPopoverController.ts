import { bindVideoInputKeyboardIsolationBoundary } from './videoInputEventIsolation';

export const CONTROL_POPOVER_CLASS = 'aiob-video-control-bar-popover';

export type VideoControlBarPopoverCloseReason =
  | 'outside-dismiss'
  | 'toggle-dismiss'
  | 'submit'
  | 'owner-removal';

interface VideoControlBarPreferencesSnapshot {
  autoPauseEnabled: boolean;
  captureScreenshotEnabled: boolean;
}

interface VideoControlBarPopoverControllerOptions {
  doc: Document;
  button: HTMLButtonElement;
  popover: HTMLElement;
  getPreferences: () => VideoControlBarPreferencesSnapshot;
  onPopoverDismiss?: ((preferences: VideoControlBarPreferencesSnapshot) => void) | undefined;
  onPopoverClose?:
    | ((
        reason: VideoControlBarPopoverCloseReason,
        preferences: VideoControlBarPreferencesSnapshot
      ) => void)
    | undefined;
}

interface VideoControlBarPopoverController {
  trackPosition(): void;
  close(reason: VideoControlBarPopoverCloseReason): void;
}

const popoverKeyboardIsolationDisposers = new WeakMap<HTMLElement, () => void>();
const popoverCloseHandlers = new WeakMap<
  HTMLElement,
  (reason: VideoControlBarPopoverCloseReason) => void
>();

export function closeVideoControlBarPopovers(
  doc: Document,
  reason: VideoControlBarPopoverCloseReason = 'owner-removal'
): void {
  doc.querySelectorAll<HTMLElement>(`.${CONTROL_POPOVER_CLASS}`).forEach((popover) => {
    const closePopover = popoverCloseHandlers.get(popover);
    if (closePopover) {
      closePopover(reason);
      return;
    }
    disposePopoverKeyboardIsolation(popover);
    popoverCloseHandlers.delete(popover);
    popover.remove();
  });
}

export function createVideoControlBarPopoverController(
  options: VideoControlBarPopoverControllerOptions
): VideoControlBarPopoverController {
  const disposeKeyboardIsolation = bindVideoInputKeyboardIsolationBoundary(options.popover);
  popoverKeyboardIsolationDisposers.set(options.popover, disposeKeyboardIsolation);
  const reposition = () => positionPopover(options.button, options.popover);
  const view = options.doc.defaultView;
  const observer =
    typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(reposition);
  let closed = false;

  const closePopover = (reason: VideoControlBarPopoverCloseReason): void => {
    if (closed) {
      return;
    }
    closed = true;
    observer?.disconnect();
    view?.removeEventListener('resize', reposition);
    view?.removeEventListener('scroll', reposition, true);

    options.doc.removeEventListener('pointerdown', handleDocumentPointerDown, true);
    view?.removeEventListener('keydown', onEscape, true);
    disposeKeyboardIsolation();
    popoverKeyboardIsolationDisposers.delete(options.popover);
    popoverCloseHandlers.delete(options.popover);
    options.popover.remove();
    const preferences = options.getPreferences();
    if (reason === 'outside-dismiss' || reason === 'toggle-dismiss') {
      options.onPopoverDismiss?.(preferences);
    }
    options.onPopoverClose?.(reason, preferences);
  };

  function handleDocumentPointerDown(event: PointerEvent): void {
    const target = event.target;
    if (!(target instanceof Node)) {
      return;
    }
    if (options.popover.contains(target) || options.button.contains(target)) {
      return;
    }
    // Confirming the current frame is part of submitting this quick note.
    if (
      event
        .composedPath()
        .some((node) => node instanceof Element && node.hasAttribute('data-confirm-video-part'))
    )
      return;
    closePopover('outside-dismiss');
  }

  function onEscape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || !e.composedPath().includes(options.popover)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closePopover('toggle-dismiss');
    options.button.focus({ preventScroll: true });
  }
  view?.addEventListener('keydown', onEscape, true);
  popoverCloseHandlers.set(options.popover, closePopover);
  options.doc.addEventListener('pointerdown', handleDocumentPointerDown, true);
  return {
    close: closePopover,
    trackPosition() {
      reposition();
      observer?.observe(options.button);
      observer?.observe(options.popover);
      view?.addEventListener('resize', reposition);
      view?.addEventListener('scroll', reposition, true);
    }
  };
}

function disposePopoverKeyboardIsolation(popover: HTMLElement): void {
  popoverKeyboardIsolationDisposers.get(popover)?.();
  popoverKeyboardIsolationDisposers.delete(popover);
}

export function positionPopover(button: HTMLButtonElement, popover: HTMLElement): void {
  const rect = button.getBoundingClientRect();
  const view = button.ownerDocument.defaultView ?? window;
  const width = popover.offsetWidth || Math.min(332, view.innerWidth - 16);
  const height = popover.offsetHeight;
  const top = rect.top >= height + 12 ? rect.top - height - 12 : rect.bottom + 12;
  popover.style.left =
    Math.max(8, Math.min(rect.left + (rect.width - width) / 2, view.innerWidth - width - 8)) + 'px';
  popover.style.top = Math.max(8, Math.min(top, view.innerHeight - height - 8)) + 'px';
}
