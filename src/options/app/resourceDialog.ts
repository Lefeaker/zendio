import type { SchemaContext } from '@options/stitch/types';
import { el } from '@ui/stitch-runtime';

export function bindResourceDialog(
  root: HTMLElement,
  context: SchemaContext,
  close: () => void
): void {
  const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) return;
  const label = context.t?.('contactModalCloseButton', 'Close') ?? 'Close';
  const button = el('button', {
    type: 'button',
    className: 'schema-button',
    text: '×',
    'aria-label': label,
    onClick: close
  });
  dialog.querySelector('.resource-modal-header')?.append(button);
  dialog.querySelector('.resource-modal-body')?.setAttribute('tabindex', '0');
  dialog.addEventListener('keydown', (event) => handleResourceKey(event, dialog, close));
}

function handleResourceKey(event: KeyboardEvent, dialog: HTMLElement, close: () => void): void {
  if (event.defaultPrevented || event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (event.key !== 'Tab') return;
  const items = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]'
    )
  ).filter((item) => !item.closest('[hidden],[inert],[aria-hidden="true"]'));
  const first = items[0] ?? dialog;
  const last = items.at(-1) ?? dialog;
  if (
    document.activeElement === dialog ||
    document.activeElement === (event.shiftKey ? first : last)
  ) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
