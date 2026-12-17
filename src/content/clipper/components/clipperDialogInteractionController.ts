import { isMacPlatform } from './dialogShortcuts';
import { DragController } from '../shared/dragController';
export type KeyboardMove = { handled: true; deltaX: number; deltaY: number } | { handled: false };

export function resolveClipperDialogKeyboardMove(event: KeyboardEvent): KeyboardMove {
  if (!event.altKey) {
    return { handled: false };
  }

  const step = event.shiftKey ? 40 : 20;
  switch (event.key) {
    case 'ArrowUp':
      return { handled: true, deltaX: 0, deltaY: -step };
    case 'ArrowDown':
      return { handled: true, deltaX: 0, deltaY: step };
    case 'ArrowLeft':
      return { handled: true, deltaX: -step, deltaY: 0 };
    case 'ArrowRight':
      return { handled: true, deltaX: step, deltaY: 0 };
    default:
      return { handled: false };
  }
}

export function setupClipperControls(
  surface: HTMLElement,
  actions: {
    move(x: number, y: number): void;
    clamp(this: void): void;
    showHint(): void;
    shortcutsEnabled?: boolean;
    label(key: 'clipDialogInstructions' | 'cancelButton'): string;
  }
) {
  let drag: DragController | null = null;
  const hint = surface.querySelector<HTMLElement>('.clipper-comment-completed-hint');
  const header = surface.querySelector<HTMLDivElement>('.clipper-dialog-header');
  if (header) {
    drag = new DragController({
      handle: header,
      initialPosition: { x: 0, y: 0 },
      onMove: ({ x, y }) => actions.move(x, y)
    });
    drag.setPosition({ x: 0, y: 0 });
    drag.attach();
  }

  const submit = surface.querySelector<HTMLElement>('[data-action-id="clip"]');
  if (submit && actions.shortcutsEnabled) {
    submit.dataset.shortcut = isMacPlatform() ? '⌘ ↵' : 'Alt ↵';
  }
  const help = surface.querySelector<HTMLButtonElement>('[data-role="shortcut-help"]');
  if (help) {
    help.setAttribute('aria-label', actions.label('clipDialogInstructions'));
    help.onclick = () => {
      if (!hint) return;
      const visible = hint.style.display === 'block';
      actions.showHint();
      hint.style.display = visible ? 'none' : 'block';
      actions.clamp();
    };
  }
  surface
    .querySelector('[data-action-id="cancel"]')
    ?.setAttribute('aria-label', actions.label('cancelButton'));
  window.addEventListener('resize', actions.clamp);
  return drag;
}

export function handleClipperDismiss(
  event: KeyboardEvent,
  dialog: HTMLElement,
  textarea: HTMLTextAreaElement | null,
  hint: HTMLElement | null,
  cancel: () => void
) {
  if (event.isComposing || event.keyCode === 229) return true;
  if (event.key === 'Escape') {
    const open = dialog.querySelector<HTMLDetailsElement>('details[open]');
    if (open) {
      event.preventDefault();
      open.open = false;
      open.querySelector('summary')?.focus();
      return true;
    }
    if (hint?.style.display === 'block' && !textarea?.readOnly) {
      event.preventDefault();
      hint.style.display = 'none';
      textarea?.focus();
      return true;
    }
    event.preventDefault();
    cancel();
    return true;
  }

  return event.target === textarea;
}
