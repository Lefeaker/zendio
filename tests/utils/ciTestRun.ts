import { createHash, randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';

type Suite = 'unit' | 'e2e' | 'visual' | 'interaction' | 'installed-recovery';
type RunStatus = 'passed' | 'failed' | 'interrupted' | 'timedout';
type CaseStatus = 'passed' | 'failed' | 'skipped' | 'interrupted' | 'notStarted';

const jobs = new Set([
  'coverage',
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
      runner: suite === 'unit' || suite === 'e2e' ? 'vitest' : 'playwright',
      job: jobs.has(job)
        ? job
        : process.env.PLAYWRIGHT_INCLUDE_FIREFOX === '1'
          ? 'browser-firefox'
          : undefined
    };
    this.output(this.line({ event: 'start', status: 'incomplete' }));
  }

  record(identity: string, project: string, result: CaseResult) {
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
      runnerErrors: this.runnerErrors,
      uncollectedFiles: this.uncollectedFiles,
      durationMs: Math.round(performance.now() - this.started),
      runnerMaxRssKiB: process.resourceUsage().maxRSS
    });
  }

  private line(fields: object) {
    return 'zendio-test-run ' + JSON.stringify({ ...this.context, ...fields }) + '\n';
  }
}

export function startRun(suite: Suite) {
  const run = new CiTestRun(suite, (line) => process.stdout.write(line));
  // Coverage thresholds are checked after Vitest's run end. Only the process knows
  // the final exit code. A killed process leaves the start record incomplete.
  process.once('exit', (code) => {
    try {
      writeSync(1, run.endLine(code));
    } catch {
      // A closed log stream must not change the test exit code.
    }
  });
  return run;
}
