import { directoryKey } from '../../shared/exportDestinationIdentity';
import type { AutomaticVault } from '../../shared/vaultRouting';
import { resolvePath } from '../pathResolver';
import type { RequestDeadlineOptions } from '../../shared/utils/requestDeadline';
import { createVaultWriteSession, type VaultWriteSession } from '../services/obsidianWriter';
import type { VaultWriteSessionOptions } from '../services/obsidianWriter';
import {
  selectVaultForClip,
  VaultDestinationUnavailableError
} from '../services/vaultRouterService';
import type { ClassificationResult } from '../services/classificationService';
import type { Options } from '../store';
import {
  parseExportDestinationMetadata,
  toDownloadsFilename
} from '../../shared/exportDestination';
import type { ClipResultMessage, VaultConfig } from '../../shared/types';
import { hasVaultWriteTarget } from '../../shared/vaultConnection';
import {
  prepareVideoClipAttachments,
  type PreparedClipAttachments
} from './videoScreenshotAttachmentPlanner';

type ClipPayload = NonNullable<ClipResultMessage['payload']>;

export type ResolvedClipRoute =
  | {
      destination: 'downloads';
      filePath: string;
      restVault: '';
      prepared: PreparedClipAttachments;
    }
  | {
      destination: 'vault';
      filePath: string;
      vault: VaultConfig | null;
      restConfig: Options['rest'];
      prepared: PreparedClipAttachments;
      writeSession: VaultWriteSession;
    };

export interface ResolveClipRouteParams extends RequestDeadlineOptions {
  automatic?: AutomaticVault | undefined;
  options: Options;
  payload: ClipPayload;
  classification: ClassificationResult;
  requestLocalVaultPermission?: VaultWriteSessionOptions['requestLocalVaultPermission'];
}

export function resolveClipDestination(
  options: Options,
  payload: ClipPayload,
  automatic?: AutomaticVault
) {
  const selection = parseExportDestinationMetadata(payload.meta?.exportDestination);
  if (selection?.kind === 'downloads') return { destination: 'downloads' } as const;
  const { vault, restConfig } = selectVaultForClip(options, payload, automatic);
  if (hasVaultWriteTarget(restConfig)) return { destination: 'vault', vault, restConfig } as const;
  if (selection?.kind === 'primary-vault' || (selection?.kind === 'vault' && selection.vaultId))
    throw new VaultDestinationUnavailableError();
  return { destination: 'downloads' } as const;
}

export async function resolveClipRoute({
  options,
  payload,
  classification,
  automatic,
  signal,
  deadlineAt,
  requestLocalVaultPermission
}: ResolveClipRouteParams): Promise<ResolvedClipRoute> {
  const filePath = resolvePath(options.templates, payload, classification, options.domainMappings);
  const destination = payload.meta?.exportDestination;
  if (
    destination &&
    typeof destination === 'object' &&
    'directoryKey' in destination &&
    destination.directoryKey !== directoryKey(filePath)
  ) {
    throw new VaultDestinationUnavailableError();
  }
  const selected = resolveClipDestination(options, payload, automatic);
  if (selected.destination === 'downloads')
    return createDownloadsClipRoute(options, payload, filePath);
  const { vault, restConfig } = selected;

  const prepared = prepareVideoClipAttachments({
    payload,
    notePath: filePath,
    destination: 'vault',
    ...(options.video?.screenshotAttachment
      ? { screenshotAttachmentOptions: options.video.screenshotAttachment }
      : {})
  });
  const writeSession = await createVaultWriteSession(restConfig, {
    ...(signal ? { signal } : {}),
    ...(deadlineAt !== undefined ? { deadlineAt } : {}),
    ...(requestLocalVaultPermission ? { requestLocalVaultPermission } : {})
  });

  return {
    destination: 'vault',
    filePath,
    vault,
    restConfig,
    prepared,
    writeSession
  };
}

function createDownloadsClipRoute(
  options: Options,
  payload: ClipPayload,
  vaultFilePath: string
): Extract<ResolvedClipRoute, { destination: 'downloads' }> {
  const filePath = toDownloadsFilename(vaultFilePath);
  return {
    destination: 'downloads',
    filePath,
    restVault: '',
    prepared: prepareVideoClipAttachments({
      payload,
      notePath: filePath,
      destination: 'downloads',
      ...(options.video?.screenshotAttachment
        ? { screenshotAttachmentOptions: options.video.screenshotAttachment }
        : {})
    })
  };
}
