import { ambiguousAutomaticTarget } from './config/vaultRouterIdentity';
import type { ClipContext } from './types/vault';
import { sha256Hex } from './sessionDrafts/pageIdentity';
import type { OptionsState } from './types/options';
import { resolveVaultRestOptions } from './vaultConnection';
import { getActiveRoutingRules, getDefaultRoutingVault } from './vaultRouting';

// A queued export and a restored draft must never reinterpret a previewed ID
// using another endpoint. Only a digest travels with the selection.
export function destinationPreviewKey(
  options: OptionsState,
  selection: ExportDestinationSelection,
  manual: boolean,
  legacy = false
): string | undefined {
  if (selection.kind === 'downloads') return undefined;
  const router = options.vaultRouter;
  const vault = router?.vaults.find((v) => v.id === selection.vaultId && v.enabled !== false);
  const target =
    selection.kind === 'primary-vault' ? options.rest : vault && resolveVaultRestOptions(vault);
  if (!target) return undefined;
  const ambiguous = router && vault && ambiguousAutomaticTarget(router, vault.id);
  if (!manual && ambiguous) return undefined;
  // Accept a previously verified draft from the rule-list format on first
  // hydration. New saves check the actual decision with the original input.
  const routing =
    legacy && !manual && router
      ? [
          getDefaultRoutingVault(router)?.id,
          getActiveRoutingRules(router).map((r) => [r.id, r.vaultId, r.type, r.priority, r.pattern])
        ]
      : null;
  return (
    (manual ? 'manual:' : 'auto:') +
    sha256Hex(
      JSON.stringify([
        selection.kind,
        selection.vaultId,
        target.vault,
        target.baseUrl,
        target.httpUrl,
        target.httpsUrl,
        target.apiKey,
        target.localFolderId,
        routing,
        ...(ambiguous ? ['duplicate'] : [])
      ])
    )
  );
}

export function directoryKey(path: string) {
  const normalized = path.replaceAll('\\', '/');
  return sha256Hex(normalized.slice(0, normalized.lastIndexOf('/') + 1));
}

export function parseExportDestinationId(id: string): ExportDestinationSelection {
  if (id === DOWNLOADS_DESTINATION_ID) {
    return { kind: 'downloads' };
  }
  if (id === PRIMARY_VAULT_DESTINATION_ID) return { kind: 'primary-vault' };
  if (id.startsWith('vault:')) return { kind: 'vault', vaultId: decodeURIComponent(id.slice(6)) };
  // Legacy UI ids denote actual vaults; an unavailable id must never become primary REST.
  return { kind: 'vault', vaultId: id };
}

export function exportDestinationId(selection: ExportDestinationSelection): string {
  return selection.kind === 'vault'
    ? `vault:${encodeURIComponent(selection.vaultId ?? '')}`
    : selection.kind;
}

// A dormant grant can belong to a previous default. No automatic choice,
// including Downloads or a different directory, is safe until reviewed.
export function requiresFolderReview(options: OptionsState, explicit: boolean) {
  return options.localFolderReview === true && !explicit;
}

export const DOWNLOADS_DESTINATION_ID = 'downloads';
export const PRIMARY_VAULT_DESTINATION_ID = 'primary-vault';
export function createExportDestinationMetadata(
  selection: ExportDestinationSelection
): ExportDestinationMetadata {
  return selection.kind === 'vault'
    ? { kind: 'vault', ...(selection.vaultId ? { vaultId: selection.vaultId } : {}) }
    : { kind: selection.kind };
}

export type ExportDestinationKind = 'vault' | 'downloads';

export interface ExportDestinationSelection {
  kind: ExportDestinationKind | 'primary-vault';
  vaultId?: string;
}

export type ExportDestinationMetadata = ExportDestinationSelection & {
  previewKey?: string;
  directoryKey?: string;
  routingInput?: ClipContext;
};
