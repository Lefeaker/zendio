import { afterEach, expect, it, vi } from 'vitest';
import { CiTestRun } from '../../utils/ciTestRun';
import { browserResult } from '../../utils/playwrightMetrics';
import { vitestResult } from '../../utils/vitestMetrics';

afterEach(() => vi.unstubAllEnvs());

function expectEvent(line: string) {
  expect(line).toMatch(/^zendio-test-run .*\n$/);
  return expect(JSON.parse(line.slice('zendio-test-run '.length)));
}

it('reports Vitest recovery separately from a persistent failure, skip and failed setup', () => {
  const lines: string[] = [];
  const run = new CiTestRun('unit', (line) => lines.push(line));
  const retried = { duration: 9, retryCount: 2 };
  run.record('private title', '', vitestResult('passed', retried, true));
  run.record('private failure', '', vitestResult('failed', retried, true));
  run.record('private skip', '', vitestResult('skipped', undefined, true));
  run.record('private setup', '', vitestResult('skipped', undefined, false));
  run.status = 'failed';
  expectEvent(lines[0]).toMatchObject({ event: 'start', status: 'incomplete' });
  expectEvent(lines[1]).toMatchObject({ firstFailed: true, recovered: true, durationMs: 9 });
  expectEvent(run.endLine(1)).toMatchObject({
    status: 'failed',
    total: 4,
    firstFailed: 2,
    retries: 4,
    recovered: 1,
    passed: 1,
    failed: 1,
    skipped: 1,
    notStarted: 1
  });
  expect(lines.join('')).not.toContain('private');
});

it('ignores synthetic serial retries and distinguishes skips, timeouts and interruptions', () => {
  const synthetic = { status: 'skipped', workerIndex: -1, duration: 0 } satisfies Parameters<
    typeof browserResult
  >[1][number];
  expect(browserResult('passed', [synthetic, synthetic])).toMatchObject({
    status: 'notStarted',
    retries: 0
  });
  expect(browserResult('skipped', [synthetic]).status).toBe('skipped');
  expect(browserResult('passed', [{ ...synthetic, workerIndex: 0 }]).status).toBe('skipped');
  expect(browserResult('passed', []).status).toBe('notStarted');
  expect(
    browserResult('passed', [
      { status: 'timedOut', workerIndex: 0, duration: 100 },
      { status: 'interrupted', workerIndex: 1, duration: 3 }
    ])
  ).toEqual({ status: 'interrupted', firstFailed: true, retries: 1, durationMs: 103 });
  expect(vitestResult('pending', undefined, false).status).toBe('notStarted');
  expect(vitestResult('pending', { duration: 1, retryCount: 0 }, true).status).toBe('interrupted');
});

it('links recurring failures without exposing raw identities or arbitrary environment values', () => {
  vi.stubEnv('GITHUB_JOB', 'private-job');
  const lines: string[] = [];
  for (const project of ['chromium-tablet', 'private-project']) {
    const run = new CiTestRun('visual', (line) => lines.push(line));
    run.record(
      '/private/file title',
      project,
      browserResult('passed', [
        { status: 'failed', workerIndex: 0, duration: 2 },
        { status: 'passed', workerIndex: 1, duration: 1 }
      ])
    );
  }
  expect(lines.join('')).not.toContain('private');
  const firstCase = expectEvent(lines[1]);
  firstCase.toMatchObject({ device: 'chromium-tablet', recovered: true });
  firstCase.toHaveProperty('id', expect.stringMatching(/^[a-f0-9]{24}$/));
  firstCase.toHaveProperty('id', lines[3].match(/"id":"([a-f0-9]+)"/)?.[1]);
  expectEvent(lines[0]).not.toHaveProperty('run', lines[2].match(/"run":"([a-f0-9-]+)"/)?.[1]);
});

it('requires a terminal result and a successful exit even after green assertions', () => {
  const run = new CiTestRun('unit', () => {});
  expectEvent(run.endLine(0)).toMatchObject({ status: 'incomplete' });
  run.status = 'passed';
  const passed = expectEvent(run.endLine(0));
  passed.toHaveProperty('status', 'passed');
  passed.toHaveProperty('runnerMaxRssKiB', expect.any(Number));
  expectEvent(run.endLine(1)).toMatchObject({ status: 'failed', exitCode: 1 });
  run.status = 'interrupted';
  expectEvent(run.endLine(1)).toMatchObject({ status: 'interrupted' });
});
