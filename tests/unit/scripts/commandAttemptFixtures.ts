import { chmodSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanEnvironment, temporaryRoot } from './commandBoundaryFixtures';

// CI fixtures model a clean checkout, independently of the developer's local .env files.
// Other directories still use the real private attempt roots created by each fixture.
export function readCiFixtureDirectory(path: string): string[] {
  return path === resolve('.') ? ['package.json', 'package-lock.json'] : readdirSync(path);
}

export function ciInstallFixture(jobClass = 'generic-v1', timeout = '30', job = 'unit-contract') {
  const runnerTemp = realpathSync(temporaryRoot());
  const output = join(runnerTemp, 'github-output');
  const startCentiseconds = '100000';
  const environment = cleanEnvironment({
    CI: 'true',
    GITHUB_ACTIONS: 'true',
    GITHUB_JOB: job,
    GITHUB_OUTPUT: output,
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_RUN_ID: '123456',
    ImageOS: 'ubuntu24',
    ImageVersion: '20260818.1',
    RUNNER_ARCH: 'X64',
    RUNNER_OS: 'Linux',
    RUNNER_TEMP: runnerTemp,
    ZENDIO_JOB_CLASS: jobClass,
    ZENDIO_JOB_TIMEOUT_MINUTES: timeout
  });
  writeFileSync(output, '', { mode: 0o600 });
  chmodSync(output, 0o600);
  writeFileSync(
    join(runnerTemp, `zendio-command-start-123456-2-${job}.receipt`),
    [
      'zendio-ci-command-start-v1',
      '123456',
      '2',
      job,
      jobClass,
      timeout,
      'Linux',
      'X64',
      'ubuntu24',
      '20260818.1',
      startCentiseconds,
      ''
    ].join('\n'),
    { mode: 0o600 }
  );
  return {
    environment,
    output,
    runnerTemp,
    operations: {
      readUptimeCentiseconds: () => 100010,
      readDirectoryOperation: readCiFixtureDirectory
    }
  };
}

export function releaseAttemptFixture(
  browser: 'chrome' | 'edge' | 'firefox',
  phase: 'prepare' | 'publish' | 'submit' = 'prepare'
) {
  const runnerTemp = realpathSync(temporaryRoot());
  const runId = '123456';
  const runAttempt = '1';
  const jobClass =
    phase === 'prepare'
      ? `${browser}-prepare-v1`
      : browser !== 'firefox'
        ? `${browser}-publish-v1`
        : 'firefox-submit-v1';
  const rootName =
    jobClass === 'chrome-prepare-v1'
      ? `zendio-chrome-${runId}-${runAttempt}`
      : jobClass === 'firefox-prepare-v1'
        ? `zendio-firefox-${runId}-${runAttempt}`
        : jobClass === 'chrome-publish-v1' || jobClass === 'edge-publish-v1'
          ? `zendio-${browser}-publish-${runId}-${runAttempt}`
          : `zendio-firefox-submit-${runId}-${runAttempt}`;
  const attemptRoot = join(runnerTemp, rootName);
  mkdirSync(attemptRoot, { mode: 0o700 });
  chmodSync(attemptRoot, 0o700);
  const output = join(runnerTemp, 'github-output');
  writeFileSync(output, '', { mode: 0o600 });
  chmodSync(output, 0o600);
  return {
    attemptRoot,
    output,
    environment: cleanEnvironment({
      CI: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_JOB: `${browser}-${phase}`,
      GITHUB_OUTPUT: output,
      GITHUB_RUN_ATTEMPT: runAttempt,
      GITHUB_RUN_ID: runId,
      ImageOS: 'ubuntu24',
      ImageVersion: '20260818.1',
      RUNNER_ARCH: 'X64',
      RUNNER_OS: 'Linux',
      RUNNER_TEMP: runnerTemp,
      ZENDIO_JOB_CLASS: jobClass,
      ZENDIO_JOB_TIMEOUT_MINUTES:
        jobClass === 'chrome-prepare-v1'
          ? '75'
          : jobClass === 'firefox-prepare-v1'
            ? '120'
            : jobClass === 'chrome-publish-v1' || jobClass === 'edge-publish-v1'
              ? '60'
              : '90',
      ZENDIO_RUNNER_ENVIRONMENT: 'github-hosted'
    })
  };
}
