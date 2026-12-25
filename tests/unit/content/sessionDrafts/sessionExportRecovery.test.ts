import { describe, expect, it, vi } from 'vitest';
import {
  decideSessionExportRecovery,
  resolveSessionExportFailure
} from '@content/sessionDrafts/sessionExportRecovery';
import {
  prepareSessionExportDispatch,
  type SessionExportAttempt
} from '@shared/sessionDrafts/exportAttempt';

const attempt: SessionExportAttempt = {
  operationId: 'op_export1',
  startedAt: 1000,
  snapshotId: 'a'.repeat(64),
  outcome: 'unknown',
  attachmentProgress: {
    operationId: 'op_export1',
    planId: 'b'.repeat(64),
    storageTarget: 'downloads',
    total: 2,
    phase: 'attachments',
    confirmed: [{ id: 'one', outputPath: 'note/one.jpg' }]
  }
};

describe('session export recovery decisions', () => {
  it('does not resample live edits or reconstruct sources for an unresolved or blocked attempt', () => {
    const snapshot = vi.fn(() => attempt.snapshotId);
    const available = vi.fn(() => true);
    expect(decideSessionExportRecovery(attempt, undefined, snapshot, available)).toBe('prompt');
    expect(
      decideSessionExportRecovery(
        prepareSessionExportDispatch(attempt),
        'continue',
        snapshot,
        available
      )
    ).toBe('unavailable');
    expect(snapshot).not.toHaveBeenCalled();
    expect(available).not.toHaveBeenCalled();
  });

  it('honors an explicit save-again over a saved marker and never needs the old bytes to confirm it', () => {
    const saved: SessionExportAttempt = { ...attempt, outcome: 'saved' };
    const snapshot = vi.fn(() => saved.snapshotId);
    const unavailable = vi.fn(() => false);
    expect(decideSessionExportRecovery(saved, 'save-again', snapshot, unavailable)).toBe(
      'save-again'
    );
    expect(snapshot).not.toHaveBeenCalled();
    expect(decideSessionExportRecovery(saved, undefined, snapshot, unavailable)).toBe('confirmed');
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(unavailable).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'uses the correct prefix without mutating either marker when writeRequested=%s',
    (writeRequested) => {
      const dispatched = prepareSessionExportDispatch(attempt);
      const { failure, update } = resolveSessionExportFailure({
        result: undefined,
        category: 'connection',
        writeRequested,
        continuation: attempt,
        state: { exportAttempt: dispatched, exportDispatched: false }
      });
      expect(failure.outcome).toBe('unknown');
      expect(update?.attempt).toEqual(writeRequested ? dispatched : attempt);
      expect(update?.discardPayload).toBe(writeRequested);
      expect(attempt.attachmentProgress?.blocked).toBeUndefined();
      expect(dispatched.attachmentProgress?.blocked).toBe(true);
    }
  );
});
