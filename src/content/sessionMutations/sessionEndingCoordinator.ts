import type {
  SessionExportAttempt,
  SessionExportRecoveryAction
} from '@shared/sessionDrafts/exportAttempt';

interface SessionEndingOptions {
  state: {
    ending: boolean;
    disconnected: boolean;
    exportDispatched: boolean;
    exportAttempt: SessionExportAttempt | undefined;
    exportRecoveryAction: SessionExportRecoveryAction | undefined;
    flushNotebook: (() => Promise<boolean>) | undefined;
  };
  waitForIdle(): Promise<void>;
  comments(): Record<string, string>;
  submit(id: string, comment: string): Promise<boolean>;
  hasPendingFinalization(): boolean;
  present(mode: 'busy' | 'retry' | 'ready'): void;
  onError(error: Error): void;
}

/** Join repeated requests before any async work. Pasted images still need a writable
 * notebook until flush completes. Lock the panel before draining or submitting rows. */
export function createSessionEndingCoordinator(options: SessionEndingOptions) {
  let pending: Promise<void> | null = null;
  const { state } = options;
  return (
    action: () => Promise<void>,
    finish?: { recovery: SessionExportRecoveryAction | undefined }
  ): Promise<void> => {
    if (state.disconnected) return Promise.resolve();
    if (pending) return pending;
    const recovery = finish?.recovery ?? state.exportRecoveryAction;
    state.exportRecoveryAction = undefined;
    async function close() {
      if (finish && state.flushNotebook && !(await state.flushNotebook())) return;
      if (state.disconnected) return;
      state.ending = true;
      options.present('busy');
      await options.waitForIdle();
      if (state.disconnected || (recovery && !state.exportAttempt)) return;
      // Confirmation and continuation must compare against the original attempt.
      if (
        finish &&
        !state.exportDispatched &&
        (!state.exportAttempt || recovery === 'save-again')
      ) {
        const drafts = Object.entries(options.comments());
        for (const [id, comment] of drafts) {
          if (state.disconnected || !(await options.submit(id, comment))) return;
        }
        if (state.disconnected) return;
      }
      state.exportRecoveryAction = recovery;
      await action();
    }
    pending = close()
      .catch((error) => options.onError(error instanceof Error ? error : new Error(String(error))))
      .finally(() => {
        pending = null;
        state.exportRecoveryAction = undefined;
        const unfinished = options.hasPendingFinalization();
        state.ending = state.disconnected || unfinished;
        options.present(unfinished ? 'retry' : 'ready');
      });
    return pending;
  };
}
