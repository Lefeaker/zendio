import type {
  Reporter,
  TestCase,
  TestDiagnostic,
  TestModule,
  TestRunEndReason,
  TestState
} from 'vitest/node';
import { startRun, type CaseResult } from './ciTestRun';

export function vitestResult(
  state: TestState,
  diagnostic: Pick<TestDiagnostic, 'retryCount' | 'duration'> | undefined,
  declaredOrReady: boolean
): CaseResult {
  const retries = diagnostic?.retryCount ?? 0;
  let status: CaseResult['status'];
  if (state === 'pending') status = diagnostic ? 'interrupted' : 'notStarted';
  else if (state === 'skipped' && !declaredOrReady && !diagnostic) status = 'notStarted';
  else status = state;
  return {
    status,
    firstFailed: status === 'failed' || retries > 0,
    retries,
    durationMs: diagnostic?.duration ?? 0
  };
}

export default class VitestMetrics implements Reporter {
  private readonly run;
  private readonly declaredOrReady = new Set<string>();

  constructor(options: { suite: 'unit' | 'e2e' }) {
    this.run = startRun(options.suite);
  }

  onTestRunStart(files: readonly object[]) {
    this.run.uncollectedFiles = files.length;
  }

  onTestModuleCollected(module: TestModule) {
    this.run.uncollectedFiles--;
    // A failed beforeAll can later mark all of its children skipped.
    for (const test of module.children.allTests()) {
      if (test.options.mode === 'skip' || test.options.mode === 'todo')
        this.declaredOrReady.add(test.id);
    }
  }

  onTestCaseReady(test: TestCase) {
    // ctx.skip() drops the start time, so diagnostic() alone cannot identify runtime skips.
    this.declaredOrReady.add(test.id);
  }

  onTestRunEnd(
    modules: readonly TestModule[],
    errors: readonly object[],
    reason: TestRunEndReason
  ) {
    this.run.runnerErrors = errors.length;
    for (const module of modules) {
      this.run.runnerErrors += module.errors().length;
      for (const suite of module.children.allSuites())
        this.run.runnerErrors += suite.errors().length;
      for (const test of module.children.allTests()) {
        this.run.record(
          JSON.stringify([module.relativeModuleId, test.fullName]),
          '',
          vitestResult(test.result().state, test.diagnostic(), this.declaredOrReady.has(test.id))
        );
      }
    }
    this.run.status = reason;
  }
}
