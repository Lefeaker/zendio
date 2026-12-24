import { createHash, randomUUID } from 'node:crypto';
import type { StateMetrics, interruptionTiming } from './stateMetrics';
import { loadavg } from 'node:os';
import { writeWatchLine } from '../../scripts/utils/testWatch.mjs';

const knownWatches = new Set([
  'session-counter',
  'usage-init',
  'notebook-download',
  'video-draft',
  'release-uuid',
  'workflow-mutations',
  'copy-scan',
  'uncatalogued-scan',
  'video-status',
  'draft-sequence',
  'yaml-url'
]);

type Suite = 'combined' | 'unit' | 'e2e' | 'visual' | 'interaction' | 'installed-recovery';
type RunStatus = 'passed' | 'failed' | 'interrupted' | 'timedout';
type CaseStatus = 'passed' | 'failed' | 'skipped' | 'interrupted' | 'notStarted';

const jobs = new Set([
  'coverage',
  'draft-model',
  'e2e-vitest',
  'visual',
  'browser-yaml',
  'browser-reader-panel',
  'browser-smoke',
  'browser-video',
  'browser-firefox',
  'browser-state',
  'browser-architecture'
]);
const devices = new Set([
  'chromium-desktop',
  'chromium-tablet',
  'chromium-mobile',
  'firefox-desktop'
]);

export interface CaseResult {
  status: CaseStatus;
  firstFailed: boolean;
  retries: number;
  durationMs: number;
}

// Emit only fixed keys and known dimensions. Never serialize runner objects or their errors.
export class CiTestRun {
  private readonly started = performance.now();
  private readonly counts = {
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    interrupted: 0,
    notStarted: 0,
    firstFailed: 0,
    retries: 0,
    recovered: 0
  };
  private readonly failures = new Map<string, { observedAt: string; load1m?: number }>();
  private readonly watchSamples: Record<string, number> = {};
  private readonly projects = new Set<string>();
  private readonly context;
  status?: RunStatus;
  runnerErrors = 0;
  uncollectedFiles = 0;

  constructor(
    suite: Suite,
    private readonly output: (line: string) => void
  ) {
    const job = process.env.GITHUB_JOB ?? '';
    this.context = {
      version: 1,
      run: randomUUID(),
      suite,
      runner: suite === 'unit' || suite === 'e2e' || suite === 'combined' ? 'vitest' : 'playwright',
      job: jobs.has(job)
        ? job
        : process.env.PLAYWRIGHT_INCLUDE_FIREFOX === '1'
          ? 'browser-firefox'
          : undefined
    };
    this.output(this.line({ event: 'start', status: 'incomplete' }));
  }

  // Sample when the runner reports a failure, before a long suite or retry can hide the load.
  observeFailure(identity: string) {
    if (!this.failures.has(identity)) {
      this.failures.set(identity, {
        observedAt: new Date().toISOString(),
        load1m: process.platform === 'win32' ? undefined : loadavg()[0]
      });
    }
  }

  record(identity: string, project: string, result: CaseResult, label?: string) {
    const watch = label && knownWatches.has(label) ? label : undefined;
    if (watch) this.watchSamples[watch] = (this.watchSamples[watch] ?? 0) + 1;
    const device = devices.has(project) ? project : undefined;
    if (device) this.projects.add(device);
    const { status, firstFailed, retries, durationMs } = result;
    const recovered = firstFailed && retries > 0 && status === 'passed';
    this.counts.total++;
    this.counts[status]++;
    this.counts.firstFailed += Number(firstFailed);
    this.counts.retries += retries;
    this.counts.recovered += Number(recovered);
    if (status === 'passed' && !retries) return;
    const id = createHash('sha256').update(identity).digest('hex').slice(0, 24);
    this.output(
      this.line({
        event: 'case',
        watch,
        ...this.failures.get(identity),
        id,
        device,
        status,
        firstFailed,
        retries,
        recovered,
        durationMs: Math.round(durationMs)
      })
    );
  }

  observe(
    event: ReturnType<StateMetrics['finish']> | NonNullable<ReturnType<typeof interruptionTiming>>
  ) {
    this.output(this.line(event));
  }

  endLine(exitCode: number) {
    let status = this.status ?? 'incomplete';
    if (status === 'passed' && (exitCode || this.runnerErrors || this.counts.failed))
      status = 'failed';
    if (
      status === 'passed' &&
      (this.counts.interrupted || this.counts.notStarted || this.uncollectedFiles)
    )
      status = 'incomplete';
    return this.line({
      event: 'end',
      status,
      exitCode,
      devices: [...this.projects],
      ...this.counts,
      watchSamples: this.watchSamples,
      runnerErrors: this.runnerErrors,
      uncollectedFiles: this.uncollectedFiles,
      durationMs: Math.round(performance.now() - this.started),
      runnerMaxRssKiB: process.resourceUsage().maxRSS
    });
  }

  private line(fields: object) {
    return (
      'zendio-test-run ' +
      JSON.stringify({ ...this.context, time: new Date().toISOString(), ...fields }) +
      '\n'
    );
  }
}

export function startRun(suite: Suite) {
  const run = new CiTestRun(suite, writeWatchLine);
  // Coverage thresholds are checked after Vitest's run end. Only the process knows
  // the final exit code. A killed process leaves the start record incomplete.
  process.once('exit', (code) => writeWatchLine(run.endLine(code)));
  return run;
}
