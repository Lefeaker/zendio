import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult
} from '@playwright/test/reporter';
import { basename } from 'node:path';
import { lifecycleFile, notebookFile, interruptionTiming, StateMetrics } from './stateMetrics';
import { startRun, type CaseResult } from './ciTestRun';

type Attempt = Pick<TestResult, 'status' | 'workerIndex' | 'duration'>;

export function browserResult(
  expected: TestCase['expectedStatus'],
  attempts: Attempt[]
): CaseResult {
  // Playwright appends a synthetic skip for downstream serial tests on every failure.
  const executed = attempts.filter(
    (result) => result.status !== 'skipped' || result.workerIndex >= 0
  );
  const first = executed[0];
  const last = attempts[attempts.length - 1];
  const firstFailed = Boolean(
    first &&
    first.status !== 'skipped' &&
    first.status !== 'interrupted' &&
    first.status !== expected
  );
  let status: CaseResult['status'];
  if (!last) status = 'notStarted';
  else if (last.status === 'interrupted') status = 'interrupted';
  else if (last.status === 'skipped') {
    status = last.workerIndex < 0 && expected !== 'skipped' ? 'notStarted' : 'skipped';
  } else status = last.status === expected ? 'passed' : 'failed';
  return {
    status,
    firstFailed,
    retries: Math.max(0, executed.length - 1),
    durationMs: attempts.reduce((ms, attempt) => ms + attempt.duration, 0)
  };
}

export default class PlaywrightMetrics implements Reporter {
  private tests: TestCase[] = [];
  private readonly run;
  private readonly loaded = StateMetrics.snapshot();
  private resources?: StateMetrics;

  constructor(options: { suite: 'visual' | 'interaction' | 'installed-recovery' }) {
    if (!process.argv.includes('--list')) this.run = startRun(options.suite);
  }

  onBegin(_config: FullConfig, suite: Suite) {
    this.tests = suite.allTests();
    if (
      this.run &&
      this.tests.some((test) =>
        [lifecycleFile, notebookFile].includes(basename(test.location.file))
      )
    ) {
      this.resources = new StateMetrics(this.loaded);
    }
  }

  onTestBegin() {
    this.resources?.begin();
  }

  onTestEnd(test: TestCase, result: TestResult) {
    if (this.resources) {
      this.resources.endAttempt(test, result);
      const timing = interruptionTiming(test.tags, result);
      if (timing) this.run?.observe(timing);
    }
    if (
      result.status !== 'skipped' &&
      result.status !== 'interrupted' &&
      result.status !== test.expectedStatus
    ) {
      this.run?.observeFailure(test.id);
    }
  }

  onError() {
    if (this.run) this.run.runnerErrors++;
  }

  onEnd(result: FullResult) {
    if (!this.run) return;
    if (this.resources) this.run.observe(this.resources.finish());
    for (const test of this.tests) {
      const project = test.parent.project()?.name || 'chromium-desktop';
      const watch = test.tags.some(
        (tag) =>
          tag === '@recovery/notebook/manual-citations' ||
          tag === '@recovery/notebook/fenced-examples'
      )
        ? 'notebook-download'
        : test.annotations.find((item) => item.type === 'watch')?.description;
      this.run.record(test.id, project, browserResult(test.expectedStatus, test.results), watch);
    }
    this.run.status = result.status;
  }
}
