import { PreviewRoutingInputSchema } from '../../shared/schemas/clip.schema';
import { destinationPreviewKey } from '../../shared/exportDestinationIdentity';
import { automaticVault, type AutomaticVault } from '../../shared/vaultRouting';
import { evaluateVaultUrls } from './vaultUrlEvaluation';
import type { Options } from '../store';
import { VaultRouter } from '../vault-router';
import type { ClipPayload, ClipContext, VaultConfig } from '../../shared/types';
import { resolveVaultRestOptions } from '../../shared/vaultConnection';
import { tryParseUrl } from '../../shared/url';
import {
  parseExportDestinationMetadata,
  requiresFolderReview
} from '../../shared/exportDestination';

export class FolderReviewRequired extends Error {
  readonly failureCategory = 'validation';
}

export class VaultDestinationUnavailableError extends Error {
  readonly failureCategory = 'validation';
  constructor() {
    super('VAULT_DESTINATION_UNAVAILABLE');
    this.name = 'VaultDestinationUnavailableError';
  }
}

export interface VaultSelectionResult {
  vault: VaultConfig | null;
  restConfig: Options['rest'];
  context: ClipContext;
}

export function buildClipContext(payload: ClipPayload): ClipContext {
  return {
    url: payload.meta?.url ?? '',
    domain: payload.meta?.domain ?? deriveDomain(payload.meta?.url),
    title: payload.title ?? 'Untitled',
    content: payload.markdown.slice(0, 2000),
    type: (payload.type as ClipContext['type']) ?? 'article'
  };
}

export function checkedDestination(options: Options, payload: ClipPayload) {
  const raw = payload.meta?.exportDestination;
  const selected = parseExportDestinationMetadata(raw);
  const explicit =
    selected?.kind === 'downloads' ||
    !!(
      raw &&
      typeof raw === 'object' &&
      'previewKey' in raw &&
      typeof raw.previewKey === 'string' &&
      raw.previewKey.startsWith('manual:')
    );
  if (requiresFolderReview(options, explicit)) throw new FolderReviewRequired('FOLDER_REVIEW');
  if (raw && typeof raw === 'object' && 'previewKey' in raw) {
    if (
      !selected ||
      typeof raw.previewKey !== 'string' ||
      raw.previewKey !==
        destinationPreviewKey(options, selected, raw.previewKey.startsWith('manual:'))
    )
      throw new VaultDestinationUnavailableError();
  }
  return selected;
}

export async function prepareVaultForClip(options: Options, payload: ClipPayload) {
  const selected = checkedDestination(options, payload);
  const raw = payload.meta?.exportDestination;
  if (
    selected &&
    raw &&
    typeof raw === 'object' &&
    'previewKey' in raw &&
    typeof raw.previewKey === 'string' &&
    raw.previewKey.startsWith('auto:')
  ) {
    const original =
      'routingInput' in raw
        ? PreviewRoutingInputSchema.parse(raw.routingInput)
        : buildClipContext(payload);
    const current = options.vaultRouter
      ? await automaticVault(options.vaultRouter, original, evaluateVaultUrls)
      : null;
    if ((current?.vault?.id ?? null) !== (selected.vaultId ?? null))
      throw new VaultDestinationUnavailableError();
  }
  if (!options.vaultRouter || (selected && (selected.kind !== 'vault' || selected.vaultId)))
    return undefined;
  return automaticVault(options.vaultRouter, buildClipContext(payload), evaluateVaultUrls);
}

export function selectVaultForClip(
  options: Options,
  payload: ClipPayload,
  automatic?: AutomaticVault
): VaultSelectionResult {
  const context = buildClipContext(payload);
  const defaultRest = options.rest;
  const requestedDestination = checkedDestination(options, payload);
  if (requestedDestination?.kind === 'primary-vault') {
    return { vault: null, restConfig: defaultRest, context };
  }
  const requestedId =
    requestedDestination?.kind === 'vault' && requestedDestination.vaultId
      ? requestedDestination.vaultId
      : undefined;
  const requestedVault = options.vaultRouter?.vaults.find((vault) => vault.id === requestedId);
  if (requestedId) {
    if (!requestedVault || requestedVault.enabled === false) {
      throw new VaultDestinationUnavailableError();
    }
  }

  if (!options.vaultRouter || options.vaultRouter.vaults.length === 0) {
    return { vault: null, restConfig: defaultRest, context };
  }

  const router = new VaultRouter(options.vaultRouter);
  const selectedVault =
    requestedVault ??
    (automatic ? automatic.vault : (router.selectVault(context) ?? router.getDefaultVault()));

  if (!selectedVault) {
    return { vault: null, restConfig: defaultRest, context };
  }

  return { vault: selectedVault, restConfig: resolveVaultRestOptions(selectedVault), context };
}

function deriveDomain(url?: string): string {
  const parsed = tryParseUrl(url);
  return parsed?.hostname ?? '';
}
