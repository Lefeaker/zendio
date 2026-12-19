import { afterEach, expect, it, vi } from 'vitest';
import { treeSample, interruptionTiming } from '../../utils/stateMetrics';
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

it('counts clean watch samples and marks recovered first failures without logging untrusted labels', () => {
  const lines: string[] = [];
  const run = new CiTestRun('interaction', (line) => lines.push(line));
  const clean = {
    status: 'passed',
    firstFailed: false,
    retries: 0,
    durationMs: 8
  } satisfies Parameters<CiTestRun['record']>[2];
  run.record('private input', '', clean, 'session-counter');
  run.record('private input', '', { ...clean, firstFailed: true, retries: 1 }, 'session-counter');
  run.record(
    'private failure',
    '',
    { ...clean, status: 'failed', firstFailed: true },
    'private label'
  );
  expect(lines).toHaveLength(3);
  expectEvent(lines[1]).toMatchObject({
    watch: 'session-counter',
    status: 'passed',
    firstFailed: true,
    recovered: true
  });
  expectEvent(lines[2]).not.toHaveProperty('watch');
  expectEvent(run.endLine(1)).toMatchObject({
    watchSamples: { 'session-counter': 2 },
    failed: 1,
    recovered: 1
  });
  expect(lines.join('')).not.toContain('private');
});

it('keeps the first observation time even when later attempts and the suite end arrive much later', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const lines: string[] = [];
    const run = new CiTestRun('unit', (line) => lines.push(line));
    const observedAt = '2026-12-15T10:00:00.000Z';
    vi.setSystemTime(new Date(observedAt));
    run.observeFailure('private case');
    vi.setSystemTime(new Date('2026-12-15T10:05:00.000Z'));
    run.observeFailure('private case');
    run.record(
      'private case',
      '',
      { status: 'failed', firstFailed: true, retries: 1, durationMs: 20 },
      'yaml-url'
    );
    expectEvent(lines[1]).toMatchObject({ watch: 'yaml-url', observedAt });
    expect(lines[1]).not.toContain('private');
  } finally {
    vi.useRealTimers();
  }
});

it('appends local JSON lines and keeps CI output even if local storage is unavailable', async () => {
  const appendFileSync = vi.fn();
  const writeSync = vi.fn();
  vi.resetModules();
  vi.doMock('node:fs', () => ({ mkdirSync: vi.fn(), appendFileSync, writeSync }));
  try {
    const { writeWatchLine } = await import('../../../scripts/utils/testWatch.mjs');
    vi.stubEnv('CI', undefined);
    const start = 'zendio-test-run {"event":"start"}\n';
    const lint = 'zendio-watch {"event":"lint"}\n';
    writeWatchLine(start);
    writeWatchLine(lint);
    expect(appendFileSync).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/tmp[/\\]quality[/\\]test-watch\.jsonl$/),
      '{"event":"start"}\n'
    );
    expect(appendFileSync).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/test-watch\.jsonl$/),
      '{"event":"lint"}\n'
    );
    appendFileSync.mockImplementation(() => {
      throw new Error('private path');
    });
    expect(() => writeWatchLine(start)).not.toThrow();
    expect(writeSync).toHaveBeenCalledWith(2, '[zendio-watch] unable to write observation\n');
    vi.stubEnv('CI', 'true');
    writeWatchLine(lint);
    expect(writeSync).toHaveBeenCalledWith(1, lint);
    expect(appendFileSync).toHaveBeenCalledTimes(3);
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});

it('samples only the runner and descendants regardless of procfs order or exits', () => {
  const read = (pid: number) => {
    if (pid === 4) throw new Error('already exited');
    return 'PPid:\t' + (pid - 1) + '\nVmRSS:\t' + pid * 100 + ' kB\n';
  };
  expect(treeSample(2, ['3', 'self', '1', '2', '4', '5'], read)).toEqual({
    rssKiB: 500,
    processes: 2
  });
  expect(treeSample(2, ['3', '4'], read)).toBeUndefined();
});

it('reports the interrupted destination and phase durations without exposing step content', () => {
  const common = {
    annotations: [],
    attachments: [],
    startTime: new Date(),
    titlePath: () => [],
    steps: []
  };
  const api = {
    ...common,
    category: 'pw:api',
    title: 'private input',
    duration: 25,
    location: { file: 'private path', line: 13, column: 2 }
  };
  const result = {
    status: 'passed',
    retry: 1,
    duration: 42,
    steps: [
      { ...common, category: 'test.step', title: 'reload', duration: 30, steps: [api] },
      { ...common, category: 'test.step', title: 'private label', duration: 12 }
    ]
  } satisfies Parameters<typeof interruptionTiming>[1];
  const sample = interruptionTiming(['@recovery/interruption/local'], result);
  expect(sample).toMatchObject({
    destination: 'local',
    retry: 1,
    phasesMs: { reload: 30 },
    longestMs: 25,
    longestLine: 13
  });
  expect(JSON.stringify(sample)).not.toContain('private');
  expect(interruptionTiming(['@recovery/interruption/private'], result)).toBeUndefined();
});
