import { describe, expect, it, vi } from 'vitest';
import { createSessionEndingCoordinator } from '@content/sessionMutations/sessionEndingCoordinator';
import type { SessionExportRecoveryAction } from '@shared/sessionDrafts/exportAttempt';

function delayedFinish() {
  const resumes: Array<() => Promise<void>> = [];
  const state: Parameters<typeof createSessionEndingCoordinator>[0]['state'] = {
    ending: false,
    disconnected: false,
    exportDispatched: false,
    exportAttempt: {
      operationId: 'op_first1',
      snapshotId: 'a'.repeat(64),
      outcome: 'unknown',
      startedAt: 10
    },
    exportRecoveryAction: undefined,
    flushNotebook: vi.fn(() => Promise.resolve(true))
  };
  const submit = vi.fn(() => Promise.resolve(true));
  const run = createSessionEndingCoordinator({
    state,
    submit,
    aroundFinish: (resume) => {
      resumes.push(resume);
      return Promise.resolve();
    },
    waitForIdle: () => Promise.resolve(),
    comments: () => ({ first: 'latest text' }),
    hasPendingFinalization: () => state.exportDispatched,
    present: vi.fn(),
    onError: (error) => {
      throw error;
    }
  });
  const writes: Array<SessionExportRecoveryAction | undefined> = [];
  const finish = (recovery: SessionExportRecoveryAction) =>
    run(
      () => {
        writes.push(state.exportRecoveryAction);
        return Promise.resolve();
      },
      { recovery }
    );
  return { resumes, state, submit, run, finish, writes };
}

describe('deferred export confirmation', () => {
  const actions: SessionExportRecoveryAction[] = ['save-again', 'confirm-saved', 'continue'];
  it.each(actions)('keeps %s bound to one accepted action', async (recovery) => {
    const { finish, writes, resumes, state, submit } = delayedFinish();
    await finish(recovery);
    expect(state.flushNotebook).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    const [resume] = resumes;
    if (!resume) throw new Error('Missing confirmation');
    await Promise.all([resume(), resume()]);
    await resume();
    expect(writes).toEqual([recovery]);
    expect(submit).toHaveBeenCalledTimes(recovery === 'save-again' ? 1 : 0);
    expect(state.flushNotebook).toHaveBeenCalledTimes(1);
  });

  it('invalidates an old prompt when the attempt changes or the user cancels', async () => {
    const { finish, writes, resumes, state, run } = delayedFinish();
    await finish('save-again');
    if (!state.exportAttempt) throw new Error('Missing export attempt');
    state.exportAttempt = { ...state.exportAttempt, operationId: 'op_second2' };
    expect(resumes).toHaveLength(1);
    await resumes[0]?.();
    await finish('continue');
    const cancel = vi.fn(() => Promise.resolve());
    await run(cancel);
    expect(cancel).toHaveBeenCalledOnce();
    expect(resumes).toHaveLength(2);
    await resumes[1]?.();
    expect(writes).toEqual([]);
  });

  it('allows only the newest prompt and ignores confirmation after disconnect', async () => {
    const { finish, writes, resumes, state } = delayedFinish();
    await finish('confirm-saved');
    await finish('save-again');
    expect(resumes).toHaveLength(2);
    await resumes[0]?.();
    expect(writes).toEqual([]);
    await resumes[1]?.();
    expect(writes).toEqual(['save-again']);
    await finish('continue');
    state.disconnected = true;
    await resumes[2]?.();
    expect(writes).toEqual(['save-again']);
  });

  it('joins simultaneous clicks during the same confirmation and releases the prompt after review', async () => {
    const { finish, resumes, writes } = delayedFinish();
    await Promise.all([finish('continue'), finish('continue')]);
    expect(resumes).toHaveLength(1);
    await resumes[0]?.();
    expect(writes).toEqual(['continue']);
    await finish('continue');
    expect(resumes).toHaveLength(2);
  });

  it('does not ask again while retrying a dispatched export', async () => {
    const { finish, resumes, writes, state } = delayedFinish();
    state.exportDispatched = true;
    state.ending = true;
    await finish('confirm-saved');
    expect(resumes).toHaveLength(0);
    expect(writes).toEqual(['confirm-saved']);
  });

  it('ignores a changed operation even when it changes during the notebook flush', async () => {
    const { finish, resumes, writes, state } = delayedFinish();
    await finish('confirm-saved');
    state.flushNotebook = () => {
      if (state.exportAttempt) state.exportAttempt.operationId = 'op_second2';
      return Promise.resolve(true);
    };
    await resumes[0]?.();
    expect(writes).toEqual([]);
  });
});
