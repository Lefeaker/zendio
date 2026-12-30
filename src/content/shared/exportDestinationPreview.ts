import type { IOptionsRepository } from '@shared/repositories/IOptionsRepository';
import type { ExportDestinationMetadata } from '@shared/exportDestination';
import { directoryKey } from '@shared/exportDestinationIdentity';
import { getService, TOKENS } from '@shared/di';
import type { PlatformServices } from '@platform/types';
import { withRequestDeadline } from '@shared/utils/requestDeadline';
import {
  buildExportDestinationPreview,
  prepareVaultPreview,
  requiresFolderReview,
  exportDestinationId,
  type ExportDestinationSelection
} from '@shared/exportDestination';
import type { ClipPayload, CompleteOptions } from '@shared/types';
import type { ExportDestinationSurfacePreview } from '@ui/stitch-runtime';
import { getContentI18nResource } from '@content/i18n/context';
import { RUNTIME_FALLBACK_MESSAGES } from '@i18n/catalog/runtimeFallbackMessages';
import { patchExportDestinationRow } from './exportDestinationDom';

const selectionActivationPreviews = new WeakSet<ExportDestinationSurfacePreview>();

export function markSelectionActivation(
  preview: ExportDestinationSurfacePreview | undefined,
  selectionActivated: boolean
): ExportDestinationSurfacePreview | undefined {
  if (!preview || !selectionActivated) return preview;
  const renderAttemptPreview = { ...preview };
  selectionActivationPreviews.add(renderAttemptPreview);
  return renderAttemptPreview;
}

export function reconcileLiveExportDestinationRow(
  root: ParentNode,
  destination: ExportDestinationSurfacePreview | undefined
): boolean {
  const selectionActivated = destination ? selectionActivationPreviews.delete(destination) : false;
  return patchExportDestinationRow(root, destination, selectionActivated);
}

function blockedLabel() {
  return (
    getContentI18nResource()?.get('saveFailureUnsupported') ??
    RUNTIME_FALLBACK_MESSAGES.saveFailureUnsupported
  );
}

export function blockedPreview(
  preview: ExportDestinationSurfacePreview | undefined
): ExportDestinationSurfacePreview {
  if (preview?.id === '' && preview.setupUrl) return preview;
  return {
    kind: 'vault',
    id: '',
    label: blockedLabel(),
    path: '',
    hasConfiguredVault: preview?.hasConfiguredVault ?? false,
    options: (preview?.options ?? []).map((option) => ({ ...option, selected: false }))
  };
}

export async function projectDestination(
  options: CompleteOptions,
  payload: ClipPayload,
  requestedSelection: ExportDestinationSelection | null,
  previous: ExportDestinationSurfacePreview | undefined,
  setupUrl: string | undefined
) {
  // Refresh the choices, but do not retry a blocked route on the user's behalf.
  const explicit =
    requestedSelection && (requestedSelection.kind !== 'vault' || requestedSelection.vaultId);
  const automatic = explicit
    ? undefined
    : previous?.id === '' || requiresFolderReview(options, false)
      ? 'blocked'
      : await prepareVaultPreview(options, payload, (batch) =>
          withRequestDeadline(3500, {}, () =>
            getService<PlatformServices>(TOKENS.platformServices).messaging.send<number>({
              type: 'ZENDIO_ROUTE_URL',
              ...batch
            })
          )
        );
  const preview = buildExportDestinationPreview({
    options,
    payload,
    automatic,
    selection: requestedSelection,
    routingLimitLabel: blockedLabel(),
    folderReviewLabel:
      getContentI18nResource()?.get('folderReview') ?? RUNTIME_FALLBACK_MESSAGES.folderReview,
    ...(previous && requestedSelection && previous.id === exportDestinationId(requestedSelection)
      ? { selectionLabel: previous.label }
      : {}),
    ...(setupUrl ? { setupUrl } : {})
  });
  return preview;
}

export function notifyDestination(
  listener: (preview: ExportDestinationSurfacePreview | undefined) => void,
  preview: ExportDestinationSurfacePreview | undefined
): void {
  try {
    listener(preview);
  } catch (error) {
    console.warn('[ExportDestination] Destination listener failed:', error);
  }
}

type Preview = ExportDestinationSurfacePreview | undefined;
type Listener = (preview: Preview) => void;

export function previewMatches(before: Preview, next: Preview) {
  return (
    before?.id === next?.id && directoryKey(before?.path ?? '') === directoryKey(next?.path ?? '')
  );
}

// Do not persist the raw matching input in the draft or the selected target.
export function dispatchSelection(
  value: ExportDestinationMetadata | undefined,
  preview: Preview,
  ready: boolean,
  routingInput: ExportDestinationMetadata['routingInput']
) {
  if (!value || value.kind === 'downloads' || !preview?.id || !ready) return value;
  return {
    ...value,
    directoryKey: directoryKey(preview.path),
    ...(value.previewKey?.startsWith('auto:') && routingInput ? { routingInput } : {})
  };
}

export class DestinationWatch {
  private unsubscribe?: () => void;
  constructor(
    private readonly refresh: (
      load: () => Promise<CompleteOptions>
    ) => Promise<{ applied: boolean; preview: Preview }>
  ) {}
  async start(repository: IOptionsRepository, listener: Listener) {
    const stop = this.watch(repository, listener);
    const result = await this.refresh(() => repository.get());
    if (result.applied && this.unsubscribe === stop) notifyDestination(listener, result.preview);
  }
  watch(repository: IOptionsRepository, listener: Listener) {
    this.stop();
    const unsubscribe = repository.onChange((options) => {
      void this.refresh(() => Promise.resolve(options)).then((result) => {
        if (result.applied && this.unsubscribe === stop)
          notifyDestination(listener, result.preview);
      });
    });
    const stop = () => {
      if (this.unsubscribe !== stop) return;
      delete this.unsubscribe;
      unsubscribe();
    };
    this.unsubscribe = stop;
    return stop;
  }
  stop() {
    this.unsubscribe?.();
  }
}
