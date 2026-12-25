import { recoveryShard } from './recoveryShards';
import { basename } from 'node:path';
import type { FullConfig, FullResult, Reporter, Suite, TestCase } from '@playwright/test/reporter';

// Keep the required matrix independent of the loops that register browser tests.
const required = {
  'attachmentOutputIntegrity.browser.test.ts': [
    'downloads/unique-path',
    ...['rest', 'local'].flatMap((destination) =>
      ['intact', 'missing', 'changed'].map((change) => `continuation/${destination}/${change}`)
    )
  ],
  'sessionLifecycleRecovery.browser.test.ts': [
    ...['downloads', 'local', 'rest'].map((destination) => `interruption/${destination}`),
    ...['reader', 'video'].flatMap((mode) => [
      ...['revert', 'replace'].flatMap((edit) =>
        ['focus', 'blur', 'finish', 'failure'].map((action) => `edit/${mode}/${edit}/${action}`)
      ),
      ...['enter', 'autosave', 'ordinary'].flatMap((first) =>
        ['reload', 'close'].flatMap((exit) =>
          ['short', 'long'].map((size) => `exit/${mode}/${first}/${exit}/${size}`)
        )
      ),
      ...[
        'io',
        'io-live',
        'offline',
        'first-pending',
        'renew-lost',
        'renew-lost-exit',
        'renew-io',
        'io-held-only',
        'io-replied-only',
        'pending-only',
        'saved-held-only',
        'io-renew-exit',
        'io-renew-live',
        'offline-renew-wait'
      ].map((reason) => 'write/' + mode + '/' + reason),
      `edit/${mode}/queue/blur`,
      `edit/${mode}/queue/finish`,
      `exit/${mode}/initial/close/short`,
      ...[
        'unknown-export',
        'lost-save',
        'lost-close',
        'renewal',
        'cancel',
        'script',
        'default-event',
        'cached'
      ].map((reason) => `handoff/${mode}/${reason}`)
    ]),
    'export/reader/control',
    'export/reader/meta',
    ...['reader', 'video'].flatMap((mode) =>
      [
        'busy',
        'instant',
        'clear',
        'lines',
        'notebook',
        'switch-back',
        'save-again',
        'clear-again',
        'confirm-edited'
      ].map((route) => `export/${mode}/${route}`)
    )
  ],
  'optionsCrossContextMutation.browser.test.ts': [
    ...['ack', 'lost', 'delayed', 'lost-exit', 'rejected', 'unknown'].map(
      (result) => 'options/import/' + result
    ),
    ...['restart', 'exit', 'remote-aba'].map((result) => 'options/reversal/' + result),
    'options/late-replacement',
    'options/queued/ack',
    'options/queued/lost',
    'options/queued/unknown',
    'options/rejected-patch/close',
    'options/rejected-replace/reload',
    ...['reverse', 'disjoint', 'clipboard', 'replace'].flatMap((flow) => [
      `options/${flow}/reload`,
      `options/${flow}/close`
    ])
  ],
  'sessionNotebookRecovery.browser.test.ts': [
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
    'notebook/literal'
  ]
};

export interface RecoveryCase {
  location: { file: string };
  tags: string[];
  expectedStatus: TestCase['expectedStatus'];
  results: { status: TestCase['expectedStatus'] }[];
}

export function recoveryErrors(tests: RecoveryCase[], listing: boolean): string[] {
  const shard = recoveryShard();
  const missing = new Set<string>();
  for (const [file, ids] of Object.entries(required)) {
    for (const id of ids) {
      // Assign the independent manifest by ID, never from collected tests.
      const mode = id.split('/')[1];
      const owner = mode === 'reader' || mode === 'video' ? mode : 'other';
      if (!shard || shard === owner) missing.add(`${file} @recovery/${id}`);
    }
  }
  const errors: string[] = [];
  for (const test of tests) {
    const tags = test.tags.filter((tag) => tag.startsWith('@recovery/'));
    const key = `${basename(test.location.file)} ${tags.join(' ')}`;
    if (tags.length !== 1 || !missing.delete(key)) errors.push(`Unexpected or duplicate: ${key}`);
    if (test.expectedStatus !== 'passed') errors.push(`Expected ${test.expectedStatus}: ${key}`);
    if (!listing && (test.results.length !== 1 || test.results[0].status !== 'passed')) {
      errors.push(`Did not pass exactly once: ${key}`);
    }
  }
  for (const key of missing) errors.push(`Missing: ${key}`);
  return errors;
}

export default class InstalledRecoveryReporter implements Reporter {
  private tests: TestCase[] = [];

  onBegin(_config: FullConfig, suite: Suite) {
    this.tests = suite.allTests();
  }

  onEnd(result: FullResult) {
    if (result.status !== 'passed') return;
    const errors = recoveryErrors(this.tests, process.argv.includes('--list'));
    if (!errors.length) return;
    console.error('Installed recovery contract failed\n' + errors.join('\n'));
    // Playwright catches reporter exceptions. Return the status to fail the actual command.
    return Promise.resolve<Pick<FullResult, 'status'>>({ status: 'failed' });
  }
}
