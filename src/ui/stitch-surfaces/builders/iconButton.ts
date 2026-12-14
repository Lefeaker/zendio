import type { NodeSchema } from '@ui/stitch-runtime';
import { createUiIconByName, type UiIconName } from '../../foundation/icons';
import { element } from './primitives';

export function iconButton(options: {
  id: string;
  icon: UiIconName;
  label: string;
  className: string;
  size: number;
}): NodeSchema {
  const { id, label, className, icon, size } = options;
  return element(
    'button',
    {
      type: 'button',
      className,
      ariaLabel: label,
      dataset: { actionId: id },
      onClick: { id }
    },
    () => [createUiIconByName(icon, { size, strokeWidth: 1.8 })]
  );
}
