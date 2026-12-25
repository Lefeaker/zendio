import { OptionsMutationError } from '../../shared/types/optionsMutationMessages';
import type { OptionsPersistenceService } from '../services/persistence';
import { mergeOptions } from '../../shared/config/optionsMerger';
import type { AutoSaveAttemptIdentity } from './optionsControllerTypes';
import type { CompleteOptions, StoredOptions } from '../../shared/types/options';
import { deepClone } from '../utils/clone';
import type { OptionsDraftSession, OptionsMutationIntent } from './optionsDraftSession';

export interface DurableOptionsMutation {
  readonly intent: OptionsMutationIntent;
  readonly reason: 'auto' | 'manual';
}

export interface OptionsControllerDurabilityDeps {
  persist(this: void, mutation: DurableOptionsMutation): Promise<void>;
}

interface BlockedAdmission {
  readonly mutation: DurableOptionsMutation;
  readonly admissionGeneration: number;
  rethrow(): never;
}

export class OptionsControllerDurability {
  private pendingDesired: DurableOptionsMutation | null = null;
  private drainPromise: Promise<void> | null = null;
  private blockedAdmission: BlockedAdmission | null = null;
  private activeAdmissionGeneration: number | null = null;
  private discardedThroughGeneration = 0;
  private importDone: Promise<void> | null = null;

  constructor(private readonly persist: OptionsControllerDurabilityDeps['persist']) {}

  get pendingImport(): Promise<void> | null {
    return this.importDone;
  }

  // Capture edits immediately, but don't send a patch containing pre-import values
  // while the clipboard or the replacement acknowledgement is outstanding.
  beginImport(session: OptionsDraftSession, reconcile: () => void): () => void {
    // The clipboard action and direct replacement use the same boundary.
    if (this.importDone) return () => undefined;
    session.beginImport();
    let finish: () => void;
    this.importDone = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return () => {
      const releasedEdits = session.endImport();
      this.importDone = null;
      finish();
      if (releasedEdits) reconcile();
    };
  }

  async replace(
    session: OptionsDraftSession,
    persistence: OptionsPersistenceService,
    draft: StoredOptions,
    reload: () => Promise<StoredOptions>,
    onReview: (error: OptionsMutationError, identity: AutoSaveAttemptIdentity) => void
  ): Promise<CompleteOptions> {
    if (!persistence.replace) throw new Error('OPTIONS_STRICT_REPLACE_UNAVAILABLE');
    await this.flush();
    const before = session.getRevision();
    let receipt: StoredOptions;
    try {
      receipt = await persistence.replace(draft);
    } catch (error) {
      if (error instanceof OptionsMutationError && error.checkCommit) {
        if (await reloadCommitted(error.checkCommit, reload))
          return session.getAuthoritativeSnapshot();
        // Only the edits that the unconfirmed import might supersede need review.
        const prior = session.holdUnconfirmedImport();
        if (prior) onReview(error, prior);
      }
      throw error;
    }
    return session.getRevision() === before
      ? mergeOptions(receipt)
      : session.getAuthoritativeSnapshot();
  }

  enqueue(mutation: DurableOptionsMutation): void {
    const generation = mutation.intent.admissionGeneration;
    const admissionFloor = Math.max(
      this.discardedThroughGeneration,
      this.activeAdmissionGeneration ?? 0,
      this.pendingDesired?.intent.admissionGeneration ?? 0,
      this.blockedAdmission?.admissionGeneration ?? 0
    );
    if (generation <= admissionFloor) return;
    this.pendingDesired = deepClone(mutation);
    this.blockedAdmission = null;
    this.ensureDrain();
  }

  discardRetryable(): void {
    this.discardedThroughGeneration = Math.max(
      this.discardedThroughGeneration,
      this.activeAdmissionGeneration ?? 0,
      this.pendingDesired?.intent.admissionGeneration ?? 0,
      this.blockedAdmission?.admissionGeneration ?? 0
    );
    this.pendingDesired = null;
    this.blockedAdmission = null;
  }

  async handoffOnPageHide(session: OptionsDraftSession): Promise<void> {
    // The background coordinator serializes writes. This document cannot wait for
    // an earlier response or a clipboard read before sending its final patch.
    const intent = session.createIntent('pagehide');
    this.discardRetryable();
    if (intent) await this.persist({ intent, reason: 'auto' });
  }

  async flush(): Promise<void> {
    if (this.blockedAdmission) {
      this.pendingDesired = this.blockedAdmission.mutation;
      this.blockedAdmission = null;
    }
    this.ensureDrain();

    while (this.drainPromise) {
      const activeDrain = this.drainPromise;
      await activeDrain;
      this.completeDrain(activeDrain);
    }

    const blockedAdmission = this.readBlockedAdmission();
    if (blockedAdmission) blockedAdmission.rethrow();
  }

  private ensureDrain(): void {
    if (this.drainPromise || this.blockedAdmission || !this.pendingDesired) return;

    const drain = this.drain();
    this.drainPromise = drain;
    void drain.then(() => this.completeDrain(drain));
  }

  private completeDrain(drain: Promise<void>): void {
    if (this.drainPromise !== drain) return;
    this.drainPromise = null;
    this.ensureDrain();
  }

  private async drain(): Promise<void> {
    while (this.pendingDesired && !this.blockedAdmission) {
      const desired = this.pendingDesired;
      this.pendingDesired = null;
      this.activeAdmissionGeneration = desired.intent.admissionGeneration;

      try {
        await this.persist(desired);
      } catch (error) {
        const generation = desired.intent.admissionGeneration;
        const pendingDesired = this.readPendingDesired();
        if (
          generation > this.discardedThroughGeneration &&
          (!pendingDesired || pendingDesired.intent.admissionGeneration <= generation)
        ) {
          this.pendingDesired = null;
          this.blockedAdmission = {
            mutation: desired,
            admissionGeneration: generation,
            rethrow(): never {
              throw error;
            }
          };
        }
      } finally {
        this.activeAdmissionGeneration = null;
      }
    }
  }

  private readBlockedAdmission(): BlockedAdmission | null {
    return this.blockedAdmission;
  }

  private readPendingDesired(): DurableOptionsMutation | null {
    return this.pendingDesired;
  }
}

export function createOptionsControllerDurability(
  deps: OptionsControllerDurabilityDeps
): OptionsControllerDurability {
  return new OptionsControllerDurability(deps.persist);
}

// A commit receipt proves the write ran, not that its value is still current.
// A missing receipt or a failed re-read must leave the edit available for review.
export async function recoverCommittedIntent(
  check: () => Promise<boolean>,
  session: OptionsDraftSession,
  intent: OptionsMutationIntent,
  reload: () => Promise<StoredOptions>
) {
  if (await reloadCommitted(check, reload))
    return session.acknowledge(intent, 'confirmed-after-reload');
}

async function reloadCommitted(
  check: () => Promise<boolean>,
  reload: () => Promise<StoredOptions>
): Promise<boolean> {
  try {
    if (!(await check())) return false;
    await reload();
    return true;
  } catch {
    return false;
  }
}
