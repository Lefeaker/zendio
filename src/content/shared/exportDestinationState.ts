import { VaultRoutingLimitError } from '@shared/vaultRoutingLimits';
import {
  createExportDestinationMetadata,
  parseExportDestinationMetadata,
  parseExportDestinationId,
  type ExportDestinationMetadata,
  type ExportDestinationSelection
} from '@shared/exportDestination';
import type { IOptionsRepository } from '@shared/repositories/IOptionsRepository';
import type { ClipPayload, CompleteOptions } from '@shared/types';
import type { ExportDestinationSurfacePreview } from '@ui/stitch-runtime';
import { mergeExportOptions } from '@shared/config/optionsMerger';
import { buildClipContext } from '@shared/exportDestination';
import { destinationPreviewKey } from '@shared/exportDestinationIdentity';
import {
  DestinationWatch,
  dispatchSelection,
  previewMatches,
  blockedPreview,
  projectDestination,
  markSelectionActivation
} from './exportDestinationPreview';
export { reconcileLiveExportDestinationRow } from './exportDestinationPreview';
const UNCONFIRMED = 'unconfirmed';
interface DestinationRefreshResult {
  applied: boolean;
  preview: ExportDestinationSurfacePreview | undefined;
}

export class ContentExportDestinationState {
  private selection: ExportDestinationSelection | null = null;
  private ready = false;
  private previewKey: string | undefined;
  private routingInput: ExportDestinationMetadata['routingInput'];
  private lastOptions: CompleteOptions | undefined;
  private selectionIsExplicit = false;
  private preview: ExportDestinationSurfacePreview | undefined;
  private refreshTail: Promise<void> = Promise.resolve();
  private latestRefreshRevision = 0;
  private readonly observer = new DestinationWatch((load) => this.scheduleRefresh(load));
  private selectionRenderPending = false;

  constructor(
    private readonly optionsRepository: IOptionsRepository,
    private readonly createPayload: () => ClipPayload,
    private readonly setupUrl?: string
  ) {}

  get currentPreview(): ExportDestinationSurfacePreview | undefined {
    return this.preview;
  }

  get requiresSelection(): boolean {
    return !this.ready;
  }

  requireExportTarget(): ExportDestinationSurfacePreview | undefined {
    if (this.requiresSelection) throw new VaultRoutingLimitError();
    return this.preview;
  }

  get metadata(): ExportDestinationMetadata | undefined {
    if (!this.selection || (this.preview?.id === '' && !this.selectionRenderPending))
      return undefined;
    const value = createExportDestinationMetadata(this.selection);
    return this.previewKey && this.previewKey !== UNCONFIRMED
      ? { ...value, previewKey: this.previewKey }
      : value;
  }
  get dispatchMetadata() {
    return dispatchSelection(this.metadata, this.preview, this.ready, this.routingInput);
  }
  get hasExplicitSelection(): boolean {
    return this.selectionIsExplicit;
  }

  async refresh(): Promise<ExportDestinationSurfacePreview | undefined> {
    return (await this.scheduleRefresh(() => this.optionsRepository.get())).preview;
  }

  // A click must still refer to the destination that was visible before the
  // async reload. Any change requires a new action on the updated preview.
  async confirm(render: (preview: ExportDestinationSurfacePreview | undefined) => void) {
    const before = this.preview;
    const key = this.previewKey;
    const result = await this.scheduleRefresh(() => this.optionsRepository.get());
    const ok =
      result.applied &&
      this.ready &&
      key === this.previewKey &&
      previewMatches(before, this.preview);
    if (result.applied && !ok) {
      this.preview = blockedPreview(this.preview);
      this.ready = false;
      if (this.selection?.kind !== 'downloads') this.previewKey = UNCONFIRMED;
    }
    render(this.preview);
    return ok;
  }
  async checkedTarget(render: (preview: ExportDestinationSurfacePreview | undefined) => void) {
    if (!(await this.confirm(render))) throw new VaultRoutingLimitError();
    const target = this.requireExportTarget();
    return target && { ...target, dispatchDestination: this.dispatchMetadata };
  }

  startWatching(listener: Parameters<DestinationWatch['start']>[1]) {
    return this.observer.start(this.optionsRepository, listener);
  }
  watch(listener: Parameters<DestinationWatch['watch']>[1]) {
    return this.observer.watch(this.optionsRepository, listener);
  }
  dispose() {
    this.observer.stop();
  }

  private scheduleRefresh(
    loadOptions: () => Promise<CompleteOptions>
  ): Promise<DestinationRefreshResult> {
    const revision = ++this.latestRefreshRevision;
    const selectionActivated = this.selectionRenderPending;
    this.selectionRenderPending = false;
    const result = (applied: boolean): DestinationRefreshResult => ({
      applied,
      preview: markSelectionActivation(this.preview, selectionActivated)
    });
    const block = () => {
      if (revision !== this.latestRefreshRevision) return result(false);
      this.preview = blockedPreview(this.preview);
      if (!this.selectionIsExplicit && this.selection) this.previewKey = UNCONFIRMED;
      this.ready = false;
      return result(true);
    };
    this.ready = false;
    const operation = this.refreshTail.then(async (): Promise<DestinationRefreshResult> => {
      let options: CompleteOptions;
      try {
        options = mergeExportOptions(await loadOptions());
      } catch (error) {
        if (revision === this.latestRefreshRevision) {
          console.warn('[ExportDestination] Failed to refresh destination preview:', error);
        }
        return block();
      }
      if (revision !== this.latestRefreshRevision) return result(false);

      try {
        const requestedSelection = this.selectionIsExplicit ? this.selection : null;

        const payload = this.createPayload();
        const preview = await projectDestination(
          options,
          payload,
          requestedSelection,
          this.preview,
          this.setupUrl
        );
        if (revision !== this.latestRefreshRevision) return result(false);
        const selection = preview.id ? parseExportDestinationId(preview.id) : null;
        const key =
          selection && destinationPreviewKey(options, selection, this.selectionIsExplicit);
        this.lastOptions = options;
        this.routingInput = buildClipContext(payload);
        if (
          !this.preview &&
          selection &&
          key &&
          this.previewKey?.startsWith('auto:') &&
          this.previewKey === destinationPreviewKey(options, selection, false, true)
        )
          this.previewKey = key;
        // Keep a missing or replaced draft/manual destination visible, but never
        // authorize a send until the user confirms it from the current list.
        if (
          this.previewKey &&
          (this.selectionIsExplicit ||
            !this.preview ||
            this.preview.id === preview.id ||
            this.previewKey === UNCONFIRMED) &&
          key !== this.previewKey
        ) {
          this.preview = this.preview?.id === '' ? blockedPreview(preview) : preview;
          this.previewKey = UNCONFIRMED;
          return result(true);
        }
        this.previewKey = key || undefined;
        this.ready = selection?.kind === 'downloads' || !!key;
        this.preview = preview;
        this.selection = selection;
        return result(true);
      } catch (error) {
        console.warn('[ExportDestination] Failed to build destination preview:', error);
        return block();
      }
    });
    this.refreshTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  // A failed draft write must also restore an unresolved automatic choice.
  // An absent destination in a restored draft is never a new automatic choice.
  selectWithRollback(id: string): () => void {
    const { selection, selectionIsExplicit, preview, previewKey, ready } = this;
    this.select(id);
    return () => {
      this.previewKey = previewKey;
      this.ready = ready;
      this.latestRefreshRevision++;
      this.selection = selection;
      this.selectionIsExplicit = selectionIsExplicit;
      this.selectionRenderPending = false;
      this.preview = preview;
    };
  }

  select(id: string): void {
    this.latestRefreshRevision++;
    this.ready = false;
    this.selection = parseExportDestinationId(id);
    this.previewKey =
      this.lastOptions && destinationPreviewKey(this.lastOptions, this.selection, true);
    this.selectionIsExplicit = true;
    this.selectionRenderPending = true;
  }

  applyMetadata(metadata: ExportDestinationMetadata | undefined, fromDraft = false): void {
    const selection = parseExportDestinationMetadata(metadata);
    if (fromDraft && !selection) {
      this.latestRefreshRevision++;
      this.selection = null;
      this.selectionIsExplicit = false;
      this.previewKey = UNCONFIRMED;
      this.preview = blockedPreview(this.preview);
      this.ready = false;
      return;
    }
    if (selection) {
      if (fromDraft) this.preview = undefined;
      this.selection = selection;
      this.previewKey =
        metadata?.previewKey ||
        (fromDraft && selection.kind !== 'downloads' ? UNCONFIRMED : undefined);
      this.selectionIsExplicit = !this.previewKey?.startsWith('auto:');
      this.latestRefreshRevision++;
      this.ready = false;
    }
  }
}
