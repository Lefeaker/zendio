import type { ClipPromptAction, ClipPromptResponse } from '../application/clipPromptGateway';
import type { ClipperExportIdentity } from '../utils/datetime';
import {
  reconcileLiveExportDestinationRow,
  type ContentExportDestinationState
} from '../../shared/exportDestinationState';

const pending = new WeakSet<ContentExportDestinationState>();

export async function confirmClip(
  state: ContentExportDestinationState,
  root: ShadowRoot,
  input: HTMLTextAreaElement | null,
  complete: () => void
) {
  if (pending.has(state)) return;
  pending.add(state);
  const wasReadonly = input?.readOnly ?? false;
  const original = input?.value;
  if (input) input.readOnly = true;
  try {
    const blocked = state.currentPreview?.id === '';
    if (blocked) {
      root.querySelector('.export-destination-menu')?.setAttribute('open', '');
      if (state.currentPreview?.options.length) return;
    }
    const ok = await state.confirm((next) => reconcileLiveExportDestinationRow(root, next));
    if (!root.host.isConnected) return;
    if (!blocked && ok && !state.requiresSelection) {
      if (input?.value === original) complete();
      return;
    }
    root.querySelector('.export-destination-menu')?.setAttribute('open', '');
  } finally {
    if (input) input.readOnly = wasReadonly;
    pending.delete(state);
  }
}

export function clipPromptResult(
  action: ClipPromptAction,
  comment: string,
  state: ContentExportDestinationState | null,
  exportIdentity: ClipperExportIdentity | undefined
) {
  const destination = action === 'clip' ? state?.dispatchMetadata : state?.metadata;
  const result: ClipPromptResponse = {
    action,
    comment,
    ...(action === 'clip' && exportIdentity ? { exportIdentity } : {}),
    ...(destination ? { destination } : {})
  };
  if (destination && action !== 'clip' && action !== 'cancel')
    Object.defineProperty(result, 'destinationSelectionIsExplicit', {
      value: state?.hasExplicitSelection ?? false
    });
  return result;
}
