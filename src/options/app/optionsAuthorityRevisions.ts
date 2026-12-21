import { decodeStoredOptions } from '../../shared/config/storedOptionsCodec';
import { areStateValuesEqual } from '../state/stateValue';
import type { DirtyPathOwnership, OptionsDraftSessionTransition } from './optionsDraftSessionTypes';
import { OPTIONS_PATCH_PATHS, optionsPathKey, type OptionsPath } from '../state/optionsPatchModel';

export class OptionsAuthorityRevisions {
  private readonly revisions = new Map<string, number>();

  constructor(initialRevision: number) {
    this.reset(initialRevision);
  }

  reset(revision: number): void {
    OPTIONS_PATCH_PATHS.forEach((path) => this.revisions.set(optionsPathKey(path), revision));
  }

  stampExternal(
    paths: readonly OptionsPath[],
    revision: number,
    isOwnObservation: (path: OptionsPath) => boolean
  ): void {
    paths.forEach((path) => {
      if (!isOwnObservation(path)) this.revisions.set(optionsPathKey(path), revision);
    });
  }

  capture(path: OptionsPath, fallbackRevision: number): number {
    return this.revisions.get(optionsPathKey(path)) ?? fallbackRevision;
  }

  canInstall(path: OptionsPath, capturedRevision: number, fallbackRevision: number): boolean {
    return this.capture(path, fallbackRevision) <= capturedRevision;
  }
}

// Only a lossless storage normalization can acknowledge a different value.
export function matchesOptionsAcknowledgement(
  path: OptionsPath,
  value: DirtyPathOwnership['value'],
  acknowledged: DirtyPathOwnership['value']
): boolean {
  if (areStateValuesEqual(acknowledged, value)) return true;
  if (path.length !== 1 || path[0] !== 'vaultRouter') return false;
  const decoded = decodeStoredOptions({ vaultRouter: value });
  return (
    decoded.automaticWritebackIsLossless &&
    decoded.canonical.vaultRouter !== undefined &&
    areStateValuesEqual(acknowledged, decoded.runtime.vaultRouter)
  );
}

export function draftTransition(
  changedPaths: readonly OptionsPath[],
  previous: readonly string[],
  current: readonly string[]
): OptionsDraftSessionTransition {
  return {
    changed: changedPaths.length > 0,
    changedPaths,
    ownershipChanged:
      current.length !== previous.length || current.some((key, i) => key !== previous[i])
  };
}

export type LocalEdit = Omit<DirtyPathOwnership, 'authorityRevision'> & {
  review?: boolean;
  unverifiedBase?: boolean;
};

// The old write cannot be replayed without review. An edit made while it
// was in flight can be sent, even when it equals the last observed value.
export function reconcileUnconfirmedPatch(
  edits: ReadonlyMap<string, LocalEdit>,
  sent: readonly DirtyPathOwnership[]
): void {
  for (const { path, editGeneration } of sent) {
    const current = edits.get(optionsPathKey(path));
    if (!current) continue;
    if (current.editGeneration === editGeneration) current.review = true;
    else if (current.editGeneration > editGeneration) current.unverifiedBase = true;
  }
}

// Without a receipt, the old authority cannot prove that a later reversal is stored.
export function reconcileImportEdits(edits: Iterable<LocalEdit>, firstImportEdit: number): boolean {
  let review = false;
  for (const edit of edits) {
    edit.unverifiedBase = true;
    edit.review = edit.editGeneration < firstImportEdit;
    review ||= edit.review;
  }
  return review;
}

export function matchesDraftBase(edit: LocalEdit, value: DirtyPathOwnership['value']): boolean {
  if (edit.unverifiedBase) return false;
  return edit.review
    ? matchesOptionsAcknowledgement(edit.path, edit.value, value)
    : areStateValuesEqual(edit.value, value);
}
