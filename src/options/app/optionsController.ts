import type { CompleteOptions, StoredOptions } from '../../shared/types/options';
import { mergeOptions } from '../../shared/config/optionsMerger';
import { deepClone } from '../utils/clone';
import type { OptionsPersistenceService } from '../services/persistence';
import type { OptionsFormAdapter } from '../components/optionsFormAdapter';
import { OptionsMutationError } from '../../shared/types/optionsMutationMessages';
import { OptionsAutoSaveFailureTracker } from './optionsAutoSaveFailureTracker';
import { createSaveSuccessArguments } from './optionsAutoSaveFailureTracker';
import {
  createOptionsControllerDurability,
  recoverCommittedIntent,
  type OptionsControllerDurability
} from './optionsControllerDurability';
import { createOptionsDraftSession, type OptionsDraftSession } from './optionsDraftSession';
import type {
  AutoSaveAttemptIdentity,
  AutoSaveCollector,
  OptionsControllerCallbacks,
  OptionsControllerDeps,
  SaveSnapshotOptions
} from './optionsControllerTypes';
import type {
  MountedDraftRebaseListener,
  OptionsDraftSessionTransition
} from './optionsDraftSessionTypes';

export class OptionsController {
  private snapshot: StoredOptions | null = null;
  private autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private hasPendingAutoSave = false;
  private readonly persistence: OptionsPersistenceService;
  private readonly formAdapter: OptionsFormAdapter;
  private readonly autoSaveDebounceMs: number;
  private readonly callbacks: OptionsControllerCallbacks;
  private readonly autoSaveDurability: OptionsControllerDurability;
  private draftSession: OptionsDraftSession | null = null;
  private mountedDraftRebase: MountedDraftRebaseListener | null = null;
  private unsubscribePersistence: (() => void) | null = null;
  private readonly autoSaveFailureTracker = new OptionsAutoSaveFailureTracker();

  constructor(deps: OptionsControllerDeps) {
    const { persistence, formAdapter, autoSaveDebounceMs = 400, ...callbacks } = deps;
    this.persistence = persistence;
    this.formAdapter = formAdapter;
    this.autoSaveDebounceMs = autoSaveDebounceMs;
    this.callbacks = callbacks;
    this.autoSaveDurability = createOptionsControllerDurability({
      persist: async ({ intent: queued, reason }) => {
        const intent = this.requireDraftSession().admit(queued);
        if (!intent) return;
        const session = this.requireDraftSession();
        const { intentId, admissionGeneration } = intent;
        const identity = { intentId, admissionGeneration };
        try {
          const acknowledged = mergeOptions(await this.persistence.save(intent.patches));
          const transition = this.requireDraftSession().acknowledge(intent, acknowledged);
          this.snapshot = session.getAuthoritativeSnapshot();
          this.applyMountedTransition(transition);
          if (!session.getDirtyPathKeys().length) this.autoSaveDurability.discardRetryable();
          const savedDraft = session.getWorkingDraft();
          const successArgs = createSaveSuccessArguments(reason, savedDraft, identity);
          this.callbacks.onSaveSuccess?.(...successArgs);
          if (reason === 'auto') this.recoverAutoSaveFailure(identity);
        } catch (error) {
          const check = error instanceof OptionsMutationError && error.checkCommit;
          const recovered =
            check && (await recoverCommittedIntent(check, session, intent, () => this.loadRaw()));
          if (recovered) {
            this.applyMountedTransition(recovered);
            if (!session.getDirtyPathKeys().length) this.reconcileCleanAutoSave();
            return;
          }
          session.fail(intent, !!check);
          if (reason === 'auto') {
            this.autoSaveFailureTracker.record(identity);
            this.callbacks.onSaveError?.(reason, error, identity);
          } else {
            this.callbacks.onSaveError?.(reason, error);
          }
          throw error;
        }
      }
    });

    if (persistence.subscribe)
      this.unsubscribePersistence = persistence.subscribe((options) => this.setSnapshot(options));
  }
  getSnapshot(): StoredOptions | null {
    return this.snapshot ? deepClone(this.snapshot) : null;
  }
  setSnapshot(options: StoredOptions): void {
    this.snapshot = deepClone(options);
    if (!this.draftSession) return;
    const transition = this.draftSession.observeAuthoritative(mergeOptions(options));
    this.snapshot = this.draftSession.getAuthoritativeSnapshot();
    this.applyMountedTransition(transition);
    if (!this.draftSession.getDirtyPathKeys().length) this.reconcileCleanAutoSave();
  }
  bindMountedDraftRebase(listener: MountedDraftRebaseListener): () => void {
    this.mountedDraftRebase = listener;
    return () => {
      if (this.mountedDraftRebase === listener) this.mountedDraftRebase = null;
    };
  }
  cancelAutoSave(): void {
    if (this.autoSaveTimer) clearTimeout(this.autoSaveTimer);
    this.autoSaveTimer = null;
    this.hasPendingAutoSave = false;
  }
  scheduleAutoSave(collect?: AutoSaveCollector): void {
    this.cancelAutoSave();
    let draft: CompleteOptions | StoredOptions | null | undefined;
    try {
      draft = collect ? collect() : this.formAdapter.read(this.snapshot);
    } catch (error) {
      this.callbacks.onSaveError?.('auto', error);
      return;
    }
    if (draft) {
      const transition = this.requireDraftSession().captureLocalDraft(mergeOptions(draft));
      this.applyMountedTransition({ ...transition, changed: false, changedPaths: [] }, true);
    }
    this.hasPendingAutoSave = true;
    this.autoSaveTimer = setTimeout(() => {
      this.autoSaveTimer = null;
      void this.handoffPendingAutoSave().catch(() => undefined);
    }, this.autoSaveDebounceMs);
  }
  async flushPendingAutoSave(mode?: 'pagehide' | 'reviewed'): Promise<void> {
    const session = this.draftSession;
    if (mode === 'reviewed' && session) this.scheduleAutoSave(() => session.confirmRetry());
    if (mode === 'pagehide' && session) {
      this.cancelAutoSave();
      return this.autoSaveDurability.handoffOnPageHide(session);
    }
    do {
      while (this.hasPendingAutoSave) await this.handoffPendingAutoSave();
      await this.autoSaveDurability.flush();
    } while (this.hasPendingAutoSave);
  }
  private async handoffPendingAutoSave(): Promise<void> {
    while (this.autoSaveDurability.pendingImport) await this.autoSaveDurability.pendingImport;
    if (!this.hasPendingAutoSave) return;
    this.cancelAutoSave();
    const intent = this.requireDraftSession().createIntent();
    if (intent) this.autoSaveDurability.enqueue({ intent, reason: 'auto' });
    else this.reconcileCleanAutoSave();
  }
  async loadInitialState(): Promise<StoredOptions> {
    const stored = await this.loadRaw();
    this.requireDraftSession();
    return this.getSnapshot() ?? stored;
  }
  async loadRaw(): Promise<StoredOptions> {
    const before = this.snapshot;
    const stored = await this.persistence.load();
    // The subscription may have installed a newer snapshot while the response was in transit.
    if (this.snapshot && this.snapshot !== before) return deepClone(this.snapshot);
    this.setSnapshot(stored);
    return stored;
  }
  async applyToForm(options?: StoredOptions): Promise<void> {
    await this.formAdapter.apply(options ?? this.snapshot ?? {});
  }
  beginImport(): () => void {
    return this.autoSaveDurability.beginImport(this.requireDraftSession(), () =>
      this.applyMountedTransition({ changed: false, changedPaths: [], ownershipChanged: true })
    );
  }
  async saveSnapshot(options: SaveSnapshotOptions): Promise<CompleteOptions | StoredOptions> {
    const { reason, draft } = options;
    const cloned = deepClone(draft ?? this.formAdapter.read(this.snapshot));
    const session = this.requireDraftSession();
    if (reason === 'import') {
      if (!this.persistence.replace) throw new Error('OPTIONS_STRICT_REPLACE_UNAVAILABLE');
      const finish = this.beginImport();
      try {
        await this.autoSaveDurability.flush();
        const before = session.getRevision();
        const receipt = await this.persistence.replace(cloned);
        const current =
          session.getRevision() === before
            ? mergeOptions(receipt)
            : session.getAuthoritativeSnapshot();
        const transition = session.resetAuthoritative(current);
        this.snapshot = current;
        this.applyMountedTransition(transition, true);
        this.callbacks.onSaveSuccess?.(reason, current);
        return session.getWorkingDraft();
      } catch (error) {
        this.callbacks.onSaveError?.(reason, error);
        throw error;
      } finally {
        finish();
      }
    }
    session.captureLocalDraft(mergeOptions(cloned));
    while (this.autoSaveDurability.pendingImport) await this.autoSaveDurability.pendingImport;
    const intent = session.createIntent();
    if (intent) {
      this.autoSaveDurability.enqueue({ intent, reason });
      await this.autoSaveDurability.flush();
    } else {
      this.reconcileCleanAutoSave();
      this.callbacks.onSaveSuccess?.(reason, session.getWorkingDraft());
    }
    return session.getWorkingDraft();
  }
  async saveRaw(options: StoredOptions | CompleteOptions): Promise<void> {
    await this.saveSnapshot({ reason: 'manual', draft: options });
  }
  async applyImportedConfig(options: CompleteOptions): Promise<void> {
    await this.saveSnapshot({ reason: 'import', draft: options });
    await this.applyToForm(this.requireDraftSession().getWorkingDraft());
  }
  async dispose(): Promise<void> {
    await this.flushPendingAutoSave();
    this.unsubscribePersistence?.();
    this.unsubscribePersistence = null;
  }
  private requireDraftSession(): OptionsDraftSession {
    return (this.draftSession ??= createOptionsDraftSession(mergeOptions(this.snapshot ?? {})));
  }
  private applyMountedTransition(
    transition: OptionsDraftSessionTransition,
    forceReconcile = false
  ): void {
    if (!forceReconcile && !transition.changed && !transition.ownershipChanged) return;
    this.mountedDraftRebase?.(this.requireDraftSession().getWorkingDraft(), {
      changedPaths: transition.changedPaths,
      dirtyPathKeys: this.requireDraftSession().getDirtyPathKeys()
    });
  }
  private recoverAutoSaveFailure(identity?: AutoSaveAttemptIdentity): void {
    const recovered = this.autoSaveFailureTracker.recover(
      identity,
      this.requireDraftSession().getDirtyPathKeys().length > 0
    );
    if (recovered) this.callbacks.onAutoSaveRecovered?.(recovered);
  }
  private reconcileCleanAutoSave(): void {
    this.autoSaveDurability.discardRetryable();
    this.recoverAutoSaveFailure();
  }
}
export function createOptionsController(deps: OptionsControllerDeps): OptionsController {
  return new OptionsController(deps);
}
