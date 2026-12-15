import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { TASK_GRAPH_POLICIES } from '../../../scripts/config/commandBoundaryProfiles.mjs';
import { createPreflightTaskGraph, runPreflight } from '../../../scripts/verify-preflight.mjs';

const expectedLeaves = [
  ['verify-runtime', 'npm-script-quick-v1', ['verify:runtime']],
  ['typecheck-app', 'npm-script-standard-v1', ['typecheck:app']],
  ['typecheck-tests', 'npm-script-standard-v1', ['typecheck:tests']],
  ['typecheck-strict', 'npm-script-standard-v1', ['typecheck:strict']],
  ['release-metadata-check', 'npm-script-quick-v1', ['release:metadata:check']],
  ['i18n-catalog-check', 'npm-script-standard-v1', ['i18n:catalog:check']],
  [
    'audit-i18n-uncatalogued-user-copy-check',
    'npm-script-standard-v1',
    ['audit:i18n-uncatalogued-user-copy:check']
  ],
  ['audit-ga-proxy-contract', 'npm-script-standard-v1', ['audit:ga:proxy-contract']],
  ['audit-ga-docs', 'npm-script-standard-v1', ['audit:ga:docs']],
  ['audit-ga-legacy-api', 'npm-script-standard-v1', ['audit:ga:legacy-api']],
  ['lint-quiet', 'npm-script-standard-v1', ['lint', '--', '--quiet']],
  ['build-dev', 'npm-script-build-v1', ['build:dev']],
  ['audit-ga-client-secret', 'npm-script-standard-v1', ['audit:ga:client-secret']],
  ['audit-ga-release-surface', 'npm-script-standard-v1', ['audit:ga:release-surface']],
  ['audit-imports-check', 'npm-script-standard-v1', ['audit:imports:check']],
  ['audit-ui-architecture-report', 'npm-script-standard-v1', ['audit:ui-architecture:report']],
  [
    'audit-interaction-contract-report',
    'npm-script-standard-v1',
    ['audit:interaction-contract:report']
  ],
  ['audit-options-mainline-report', 'npm-script-standard-v1', ['audit:options-mainline:report']],
  ['audit-build-report', 'npm-script-standard-v1', ['audit:build:report']],
  ['audit-performance-report', 'npm-script-standard-v1', ['audit:performance:report']]
];

const success = { ok: true, terminalReason: 'success', exitCode: 0, signal: null };

describe('preflight command graph', () => {
  it('keeps all 20 commands and budgets, with only type checks eligible to overlap', () => {
    const graph = createPreflightTaskGraph();

    expect(graph.policyId).toBe('preflight-v1');
    expect(TASK_GRAPH_POLICIES[graph.policyId]).toEqual({
      concurrency: 2,
      fullMs: 640_000,
      terminalReserveMs: 10_000
    });
    expect(graph.tasks.map(({ id, profile, args }) => [id, profile, args])).toEqual(expectedLeaves);
    expect(graph.tasks.map((task) => task.dependsOn)).toEqual([
      [],
      ['verify-runtime'],
      ['verify-runtime'],
      ['verify-runtime'],
      ['typecheck-app', 'typecheck-tests', 'typecheck-strict'],
      ...expectedLeaves.slice(4, -1).map(([id]) => [id])
    ]);
  });

  it('fills the second slot again but waits for the last type check before release metadata', async () => {
    const started: string[] = [];
    let finishApp = () => {};
    const app = new Promise<typeof success>((resolve) => {
      finishApp = () => resolve(success);
    });
    const pending = runPreflight({
      startCommand({ id }: { id: string }) {
        started.push(id);
        return {
          cancel: () => true,
          completion: id === 'typecheck-app' ? app : Promise.resolve(success)
        };
      }
    });

    // Let all immediately successful commands settle while the app check is still running.
    await setImmediate();
    const beforeAppFinished = [...started];
    finishApp();
    const result = await pending;
    expect(beforeAppFinished).toEqual([
      'verify-runtime',
      'typecheck-app',
      'typecheck-tests',
      'typecheck-strict'
    ]);
    expect(result.ok).toBe(true);
    expect(started).toEqual(expectedLeaves.map(([id]) => id));
  });

  it('cancels the active sibling and stops admission on the first type error', async () => {
    const started: string[] = [];
    const cancel = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await runPreflight({
        startCommand({ id }: { id: string }) {
          started.push(id);
          if (id === 'typecheck-tests') {
            const completion = new Promise<void>((resolve) => {
              cancel.mockImplementation(resolve);
            }).then(() => ({ ok: false, terminalReason: 'cancelled', signal: 'SIGTERM' }));
            return { cancel, completion };
          }
          const outcome =
            id === 'typecheck-app'
              ? { ok: false, terminalReason: 'nonzero', exitCode: 7 }
              : success;
          return { cancel: () => true, completion: Promise.resolve(outcome) };
        }
      });

      expect(started).toEqual(['verify-runtime', 'typecheck-app', 'typecheck-tests']);
      expect(cancel).toHaveBeenCalledWith('nonzero');
      expect(result.ok).toBe(false);
      expect(result.failed).toMatchObject([{ name: 'typecheck-app', code: 7 }]);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Root failure: typecheck-app'));
    } finally {
      error.mockRestore();
    }
  });
});
