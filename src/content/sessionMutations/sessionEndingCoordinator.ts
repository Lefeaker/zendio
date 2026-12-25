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
  /** May defer one finish for confirmation. Cancel never waits for a prompt. */
  aroundFinish?(this: void, resume: () => Promise<void>): Promise<void>;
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
  const commit = (
    action: () => Promise<void>,
    finish?: { recovery: SessionExportRecoveryAction | undefined }
  ): Promise<void> => {
    if (state.disconnected) return Promise.resolve();
    if (pending) return pending;
    const recovery = finish?.recovery ?? state.exportRecoveryAction;
    const attempt = state.exportAttempt?.operationId;
    const superseded = () =>
      Boolean(recovery && (!attempt || state.exportAttempt?.operationId !== attempt));
    state.exportRecoveryAction = undefined;
    async function close() {
      if (finish && state.flushNotebook && !(await state.flushNotebook())) return;
      if (state.disconnected) return;
      state.ending = true;
      options.present('busy');
      await options.waitForIdle();
      if (state.disconnected || superseded()) return;
      // Confirmation and continuation must compare against the original attempt.
      if (
        finish &&
        !state.exportDispatched &&
        (!state.exportAttempt || recovery === 'save-again')
      ) {
        const drafts = Object.entries(options.comments());
        for (const [id, comment] of drafts) {
          if (state.disconnected || superseded() || !(await options.submit(id, comment))) return;
        }
        if (state.disconnected || superseded()) return;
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

  if (!options.aroundFinish) return commit;
  const confirm = options.aroundFinish;
  let current: (() => Promise<void>) | undefined;
  let reviewing: Promise<void> | undefined;
  return (
    action: () => Promise<void>,
    finish?: { recovery: SessionExportRecoveryAction | undefined }
  ) => {
    if (pending) return pending;
    // A double click must join the admission already in flight. Otherwise
    // the second prompt can invalidate the first before either can proceed.
    if (finish && reviewing) return reviewing;
    current = undefined;
    if (!finish || state.disconnected || options.hasPendingFinalization())
      return commit(action, finish);
    // The UI can retain the callback beyond the lifetime of this prompt.
    const attempt = state.exportAttempt?.operationId;
    async function resume() {
      if (current !== resume) return;
      current = undefined;
      if (state.exportAttempt?.operationId === attempt) await commit(action, finish);
    }
    current = resume;
    reviewing = confirm(resume)
      .catch((error) => {
        if (current === resume) current = undefined;
        options.onError(error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => {
        reviewing = undefined;
      });
    return reviewing;
  };
}
