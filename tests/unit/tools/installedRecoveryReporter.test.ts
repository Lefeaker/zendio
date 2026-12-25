import { describe, expect, it, vi } from 'vitest';
import { recoverySelection } from '../../e2e/performance/recoveryShards';
import InstalledRecoveryReporter, {
  recoveryErrors,
  type RecoveryCase
} from '../../e2e/performance/installedRecoveryReporter';

function scenario(id: string): RecoveryCase {
  const suite = /^(continuation|downloads)\//.test(id)
    ? 'attachmentOutputIntegrity'
    : id.startsWith('notebook/')
      ? 'sessionNotebookRecovery'
      : id.startsWith('options/')
        ? 'optionsCrossContextMutation'
        : 'sessionLifecycleRecovery';
  return {
    location: { file: `/tests/e2e/${suite}.browser.test.ts` },
    tags: [`@recovery/${id}`],
    expectedStatus: 'passed',
    results: [{ status: 'passed' }]
  };
}

const cases = [
  'interruption/local',
  'interruption/rest',
  'interruption/downloads',
  'downloads/unique-path',
  'continuation/local/intact',
  'continuation/local/missing',
  'continuation/local/changed',
  'continuation/rest/intact',
  'continuation/rest/missing',
  'continuation/rest/changed',
  'notebook/undo-reopen',
  'notebook/manual-citations',
  'notebook/authored-numbers',
  'notebook/linked-mark',
  'notebook/fenced-examples',
  'notebook/pending-list',
  'notebook/pending-save',
  'notebook/timestamp-focus',
  'notebook/pending-deletion',
  'notebook/replacement/164000',
  'notebook/replacement/168000',
  'notebook/replacement/170000',
  'notebook/replacement/176000',
  'options/import/ack',
  'options/import/lost',
  'options/import/delayed',
  'options/import/lost-exit',
  'options/import/rejected',
  'options/import/unknown',
  'options/reversal/exit',
  'options/reversal/restart',
  'options/reversal/remote-aba',
  'options/late-replacement',
  ...['ack', 'lost', 'unknown'].map((kind) => `options/queued/${kind}`),
  'options/rejected-patch/close',
  'options/rejected-replace/reload',
  ...['reload', 'close'].flatMap((action) => [
    `options/reverse/${action}`,
    `options/disjoint/${action}`,
    `options/clipboard/${action}`,
    `options/replace/${action}`
  ]),
  ...['focus', 'blur', 'finish', 'failure'].flatMap((action) => [
    `edit/reader/revert/${action}`,
    `edit/reader/replace/${action}`,
    `edit/video/revert/${action}`,
    `edit/video/replace/${action}`
  ]),
  ...['reload/short', 'reload/long', 'close/short', 'close/long'].flatMap((route) => [
    `exit/reader/enter/${route}`,
    `exit/video/enter/${route}`,
    `exit/reader/autosave/${route}`,
    `exit/video/autosave/${route}`,
    `exit/reader/ordinary/${route}`,
    `exit/video/ordinary/${route}`
  ]),
  'exit/reader/initial/close/short',
  'exit/video/initial/close/short',
  'notebook/literal',
  ...[
    'offline-renew-wait',
    'io-renew-live',
    'io-renew-exit',
    'saved-held-only',
    'pending-only',
    'io-replied-only',
    'io-held-only',
    'renew-lost-exit',
    'renew-lost',
    'renew-io',
    'first-pending',
    'offline',
    'io-live',
    'io'
  ].flatMap((reason) => ['write/reader/' + reason, 'write/video/' + reason]),
  'edit/reader/queue/blur',
  'edit/reader/queue/finish',
  'edit/video/queue/blur',
  'edit/video/queue/finish',
  ...[
    'cancel',
    'script',
    'default-event',
    'cached',
    'renewal',
    'lost-save',
    'lost-close',
    'unknown-export'
  ].flatMap((reason) => [`handoff/reader/${reason}`, `handoff/video/${reason}`]),
  'export/reader/control',
  'export/reader/meta',
  ...[
    'busy',
    'instant',
    'clear',
    'lines',
    'notebook',
    'switch-back',
    'save-again',
    'clear-again',
    'confirm-edited'
  ].flatMap((route) => [`export/reader/${route}`, `export/video/${route}`])
].map(scenario);

describe('Chrome installed recovery', () => {
  it('wires the mandatory matrix into the CI production config', async () => {
    vi.stubEnv('CI', 'true');
    // Tooling runs before a build. Only the config import sees this synthetic Chrome manifest.
    vi.doMock('node:fs', () => ({
      readFileSync: () => JSON.stringify({ background: { service_worker: 'worker.js' } }),
      existsSync: () => false
    }));
    try {
      const { default: config } = await import('../../e2e/performance/installedRecovery.config');
      expect(config.forbidOnly).toBe(true);
      expect(config.retries).toBe(0);
      expect(config.testMatch).toEqual([
        '**/sessionLifecycleRecovery.browser.test.ts',
        '**/optionsCrossContextMutation.browser.test.ts',
        '**/sessionNotebookRecovery.browser.test.ts',
        '**/attachmentOutputIntegrity.browser.test.ts'
      ]);
      expect(config.webServer).toBeUndefined();
      expect(config.reporter).toEqual([
        ['list'],
        ['./installedRecoveryReporter.ts'],
        ['../../utils/playwrightMetrics.ts', { suite: 'installed-recovery' }]
      ]);
      if (!(config.grep instanceof RegExp)) throw new Error('Missing recovery tag selector');
      for (const test of cases) expect(`Renamed ${test.tags[0]}`).toMatch(config.grep);
      expect('installed notebook without a tag').not.toMatch(config.grep);
    } finally {
      vi.doUnmock('node:fs');
      vi.unstubAllEnvs();
    }
  });

  it('rejects a launch directory that differs from the verified production bundle', async () => {
    vi.resetModules();
    vi.stubEnv('PLAYWRIGHT_DIST_DIR', 'build/dist-other');
    try {
      const diagnostic = 'must launch the verified build/dist directory';
      await expect(import('../../e2e/performance/installedRecovery.config')).rejects.toThrow(
        diagnostic
      );
      await expect(import('../../e2e/performance/playwright.config')).rejects.toThrow(diagnostic);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('turns an empty green run into a failed command and preserves interruptions', async () => {
    const reporter = new InstalledRecoveryReporter();
    const timing = { startTime: new Date(), duration: 0 };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await reporter.onEnd({ ...timing, status: 'interrupted' })).toBeUndefined();
      expect(await reporter.onEnd({ ...timing, status: 'passed' })).toEqual({ status: 'failed' });
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Missing:'));
    } finally {
      error.mockRestore();
    }
  });

  it('accepts the complete collection and requires results only for execution', () => {
    const collected = cases.map((test) => ({ ...test, results: [] }));
    expect(recoveryErrors(collected, true)).toEqual([]);
    expect(recoveryErrors(collected, false)).toHaveLength(cases.length);
    expect(recoveryErrors(cases, false)).toEqual([]);
  });

  it('partitions every installed case exactly once and includes all untagged State tests', () => {
    const untagged = 'development-only case';
    const state = [...cases.map((row) => row.tags[0]), untagged];
    const assigned = [];
    const covered = [];
    try {
      for (const shard of ['reader', 'video', 'other']) {
        vi.stubEnv('ZENDIO_RECOVERY_SHARD', shard);
        const matches = (title: string, installed: boolean) => {
          const { grep, grepInvert } = recoverySelection(installed);
          const include = Array.isArray(grep) ? grep : [grep ?? /.*/];
          return (
            include.some((rule) => rule.test(title)) &&
            !grepInvert?.some((rule) => rule.test(title))
          );
        };
        assigned.push(...state.filter((title) => matches(title, false)));
        expect(matches(untagged, true)).toBe(false);
        const selected = cases.filter((row) => matches(row.tags[0], true));
        covered.push(...selected);
        expect(recoveryErrors(selected, false)).toEqual([]);
        const [first, ...rest] = selected;
        expect(recoveryErrors(rest, true)).toEqual([expect.stringContaining('Missing:')]);
        expect(recoveryErrors([first, ...selected], true)).toEqual([
          expect.stringContaining('duplicate:')
        ]);
        expect(
          recoveryErrors([{ ...first, results: [{ status: 'skipped' }] }, ...rest], false)
        ).toEqual([expect.stringContaining('Did not pass exactly once')]);
      }
      expect(assigned.sort()).toEqual(state.sort());
      expect(covered.map((row) => row.tags[0]).sort()).toEqual(
        cases.map((row) => row.tags[0]).sort()
      );
      vi.stubEnv('ZENDIO_RECOVERY_SHARD', 'all');
      expect(() => recoverySelection(true)).toThrow('Unknown recovery shard');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rejects an empty collection and an equal-count destination substitution', () => {
    expect(recoveryErrors([], true)).toHaveLength(cases.length);
    expect(recoveryErrors([cases[1], ...cases.slice(1)], true)).toEqual([
      expect.stringMatching(/duplicate: .*interruption\/rest/),
      expect.stringMatching(/Missing: .*interruption\/local/)
    ]);
  });

  it('rejects a notebook registered under the old owner even if all tags remain', () => {
    const moved = cases.map((row) =>
      row.tags[0] === '@recovery/notebook/manual-citations'
        ? { ...row, location: { file: 'sessionLifecycleRecovery.browser.test.ts' } }
        : row
    );
    expect(recoveryErrors(moved, true)).toEqual([
      expect.stringContaining('Unexpected or duplicate: sessionLifecycleRecovery'),
      expect.stringContaining('Missing: sessionNotebookRecovery')
    ]);
  });

  it('rejects both declared and runtime skips', () => {
    const remaining = cases.slice(1);
    expect(
      recoveryErrors([{ ...cases[0], expectedStatus: 'skipped' }, ...remaining], true)
    ).toEqual([expect.stringContaining('Expected skipped')]);
    expect(
      recoveryErrors([{ ...cases[0], results: [{ status: 'skipped' }] }, ...remaining], false)
    ).toEqual([expect.stringContaining('Did not pass exactly once')]);
  });
});
