import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import packageJson from '../../../package.json';
import {
  createPreflightTaskGraph,
  type PreflightTask
} from '../../../scripts/verify-preflight.mjs';
import { GITHUB_ACTION_PINS } from '../../../scripts/config/githubActionPins.mjs';

function pinnedUse(action: string, includeComment = false): string {
  const pin = GITHUB_ACTION_PINS.find((row) => row.action === action);
  if (!pin) throw new Error(`Missing GitHub Action pin: ${action}`);
  const reference = `${pin.action}@${pin.commit}`;
  return includeComment ? `${reference} # ${pin.alias}` : reference;
}

const checkoutUseWithComment = pinnedUse('actions/checkout', true);
const uploadArtifactUseWithComment = pinnedUse('actions/upload-artifact', true);

interface ParsedStep {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: string | boolean;
  continueOnError?: string | boolean;
  with?: Record<string, string>;
}

interface ParsedJob {
  env?: Record<string, string>;
  id: string;
  name?: string;
  runsOn?: string;
  timeoutMinutes?: string;
  needs?: string | string[];
  if?: string | boolean;
  continueOnError?: string | boolean;
  steps: ParsedStep[];
}

interface CiContractModule {
  parseCiWorkflowJobs(workflow: string): {
    order: string[];
    jobs: Map<string, ParsedJob>;
    topLevelFields: string[];
  };
  checkCiWorkflowContract(options?: {
    workflow?: string;
    firefoxReleaseWorkflow?: string;
    nodeAction?: string;
    packageJson?: string;
    playwrightAction?: string;
    qualityCheck?: string;
    preflightTasks?: readonly PreflightTask[];
  }): { ok: boolean; failures: string[] };
}

function read(path: string): string {
  return readFileSync(resolve(path), 'utf8');
}

function jobBlock(workflow: string, jobId: string): string {
  const marker = `  ${jobId}:\n`;
  const start = workflow.indexOf(marker);
  const rest = workflow.slice(start + marker.length);
  const next = rest.search(/\n {2}[A-Za-z0-9_-]+:\n/u);
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + marker.length + next + 1);
}

async function loadContract(): Promise<CiContractModule> {
  const url = new URL('../../../tools/report-ci-workflow-contract.mjs', import.meta.url).href;
  return (await import(url)) as CiContractModule;
}

describe('bounded CI workflow contract', () => {
  it('runs the extended draft histories on a separate read-only schedule with CI setup and a blocking runner', async () => {
    const workflow = read('.github/workflows/resilience.yml');
    expect(parse(workflow)).toMatchObject({
      on: { schedule: [{ cron: '19 20 * * *' }], workflow_dispatch: null },
      permissions: { contents: 'read' },
      jobs: {
        'draft-model': {
          steps: [
            expect.anything(),
            { with: { 'persist-credentials': false } },
            expect.anything(),
            {
              env: {
                ZENDIO_MODEL_RUNS: '1024',
                NPM_CONFIG_USERCONFIG: '${{ steps.node.outputs.npm-userconfig }}',
                NPM_CONFIG_GLOBALCONFIG: '${{ steps.node.outputs.npm-globalconfig }}'
              }
            }
          ]
        }
      }
    });
    const contract = await loadContract();
    const coverage = contract
      .parseCiWorkflowJobs(read('.github/workflows/ci.yml'))
      .jobs.get('coverage');
    const job = contract.parseCiWorkflowJobs(workflow).jobs.get('draft-model');
    if (!job || !coverage) throw new Error('Missing bounded CI jobs');
    expect(job.env).toEqual(coverage.env);
    expect(job.timeoutMinutes).toEqual(coverage.timeoutMinutes);
    expect(job.if).toBeUndefined();
    expect(job.continueOnError).toBeUndefined();
    const [bootstrap, checkout, setup, exercise] = job.steps;
    expect(job.steps).toHaveLength(4);
    expect(bootstrap).toEqual(coverage.steps[0]);
    expect(checkout.uses).toBe(coverage.steps[1].uses);
    expect(setup).toEqual(coverage.steps[2]);
    expect(exercise.if).toBeUndefined();
    expect(exercise.continueOnError).toBeUndefined();
    expect(exercise.run?.trim().split('\n').at(-1)?.trim()).toBe(
      'node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/background/sessionDraftSequence.test.ts'
    );
  });

  it('keeps the coverage summary when GitHub refuses PR writes and surfaces other errors', async () => {
    const { jobs } = parse(read('.github/workflows/ci.yml')) as {
      jobs: { coverage: { steps: ParsedStep[] } };
    };
    const script = jobs.coverage.steps.at(-1)?.with?.script;
    if (!script) throw new Error('Missing coverage reporter');
    const totals = Object.fromEntries(
      ['lines', 'statements', 'functions', 'branches'].map((name, i) => [name, { pct: 80 + i }])
    );
    const output: string[] = [];
    const messages: string[] = [];
    const report = async (status: number, existing = false) => {
      const submit =
        (kind: string) =>
        ({ body }: { body: string }) => {
          if (status) throw Object.assign(new Error('API error'), { status });
          messages.push(kind + body);
        };
      await runInNewContext(`(async () => {\n${script}\n})()`, {
        require: () => ({ readFileSync: () => JSON.stringify({ total: totals }) }),
        context: { repo: { owner: 'owner', repo: 'repo' }, issue: { number: 1 } },
        core: {
          summary: { addRaw: (text: string) => ({ write: () => output.push(text) }) },
          info: () => undefined
        },
        github: {
          paginate: () =>
            existing
              ? [
                  {
                    id: 7,
                    body: '<!-- zendio-coverage-summary -->',
                    user: { login: 'github-actions[bot]' }
                  }
                ]
              : [],
          rest: { issues: { createComment: submit('create'), updateComment: submit('update') } }
        }
      });
    };
    await report(403);
    expect(output[0]).toContain('Branches: 83%');
    expect(messages).toHaveLength(0);
    await report(0);
    await report(0, true);
    expect(messages).toEqual(
      ['create', 'update'].map((op) => op + '<!-- zendio-coverage-summary -->\n' + output[0])
    );
    await expect(report(500)).rejects.toThrow('API error');
  });

  it('accepts the committed topology and check CLI', async () => {
    const contract = await loadContract();
    expect(contract.checkCiWorkflowContract()).toEqual({ ok: true, failures: [] });

    const cli = spawnSync(process.execPath, ['tools/report-ci-workflow-contract.mjs', '--check'], {
      cwd: process.cwd(),
      encoding: 'utf8'
    });
    expect({
      status: cli.status,
      signal: cli.signal,
      stdout: cli.stdout,
      stderr: cli.stderr
    }).toEqual({ status: 0, signal: null, stdout: '', stderr: '' });
  });

  it('keeps command context at job scope and rejects missing or shadowed bindings', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const context =
      "    env:\n      ZENDIO_JOB_CLASS: static-preflight-v1\n      ZENDIO_JOB_TIMEOUT_MINUTES: '60'\n";
    expect(contract.parseCiWorkflowJobs(workflow).jobs.get('static-preflight')?.env).toEqual({
      ZENDIO_JOB_CLASS: 'static-preflight-v1',
      ZENDIO_JOB_TIMEOUT_MINUTES: '60'
    });
    expect(contract.checkCiWorkflowContract({ workflow: workflow.replace(context, '') }).ok).toBe(
      false
    );
    const shadowed = workflow.replace(
      '      - name: Verify CI workflow topology',
      '      - env:\n          ZENDIO_JOB_CLASS: generic-v1\n        name: Verify CI workflow topology'
    );
    expect(contract.checkCiWorkflowContract({ workflow: shadowed }).ok).toBe(false);
  });

  it('requires independent visual, YAML and smoke jobs to cover all Chromium projects', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const ids = ['visual', 'browser-yaml', 'browser-smoke'];
    for (const edit of [
      (block: string) => block.replace(/^ {8}run: node .*$/mu, ''),
      (block: string) => block.replace(/^ {8}run: node .*$/mu, '$& --grep=partial'),
      (block: string) => block.replace('        run: node', '        if: false\n        run: node'),
      (block: string) =>
        block.replace('        run: node', '        continue-on-error: true\n        run: node'),
      (block: string) => block.replace('    runs-on:', '    if: false\n    runs-on:'),
      (block: string) => block.replace('tests/visual/__output__/', 'wrong-output/')
    ]) {
      let mutated = workflow;
      for (const id of ids) {
        const block = jobBlock(workflow, id);
        const changed = edit(block);
        mutated = mutated.replace(block, () =>
          changed.includes('        if: false\n        run: node')
            ? changed.replace("        if: matrix.shard == 'other'\n", '')
            : changed
        );
      }
      const { failures } = contract.checkCiWorkflowContract({ workflow: mutated });
      for (const id of ids) expect(failures).toContainEqual(expect.stringContaining(`job:${id}:`));
    }
    for (const mutation of [
      workflow.replace('          - chromium-mobile', ''),
      workflow.replace('          - chromium-tablet', '          - chromium-desktop'),
      workflow.replace('playwright.visual-ci.config.ts', 'playwright.config.ts')
    ]) {
      expect(contract.checkCiWorkflowContract({ workflow: mutation }).failures).toContainEqual(
        expect.stringContaining('job:visual:')
      );
    }
    const scripts: Array<keyof typeof packageJson.scripts> = [
      'test:e2e:browser',
      'test:e2e:browser:smoke'
    ];
    for (const script of scripts) {
      const pkg = structuredClone(packageJson);
      pkg.scripts[script] += ' --grep=partial';
      expect(contract.checkCiWorkflowContract({ packageJson: JSON.stringify(pkg) }).ok).toBe(false);
    }
  });

  it('rejects execution overrides on required jobs and steps using decoded YAML keys', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const { order } = contract.parseCiWorkflowJobs(workflow);
    const overrides: Array<['step' | 'job', string, string]> = [
      ['step', 'if : false', 'cannot set if'],
      ['step', 'continue-on-error : true', 'continue-on-error'],
      ['step', '"sh\\u0065ll" : true {0}', 'shell'],
      ['step', 'working-directory: elsewhere', 'working-directory'],
      ['job', "'if' : false", 'cannot set if'],
      ['job', 'needs: [coverage]', 'needs'],
      ['job', '"continue-on-error" : true', 'continue-on-error'],
      ['job', 'defaults: { run: { shell: "true {0}" } }', 'defaults'],
      ['job', "'defaults' :\n      run:\n        working-directory: elsewhere", 'defaults']
    ];
    for (const [scope, field, diagnostic] of overrides) {
      let mutated = workflow;
      for (const id of order) {
        const block = jobBlock(workflow, id);
        const job =
          id === 'package' && field.startsWith('needs:')
            ? block.replace('    needs: [static-preflight]', '')
            : block;
        // The architecture reports are intentionally advisory. Exercise their setup instead.
        let marker = '        run: node';
        if (id === 'static-reporting-audits') marker = '        id: node';
        if (id === 'static-preflight') marker = '        run: node scripts/verify-preflight.mjs';
        if (id === 'browser-smoke')
          marker =
            '        run: node scripts/run-bounded-command.mjs --profile npm-script-build-v1';
        const replacement =
          scope === 'job'
            ? job.replace('    runs-on:', '    ' + field + '\n    runs-on:')
            : job.replace(marker, '        ' + field + '\n' + marker);
        mutated = mutated.replace(block, () => replacement);
      }
      const { failures } = contract.checkCiWorkflowContract({ workflow: mutated });
      for (const id of order) {
        const failure = failures.find((message) => message.startsWith(`job:${id}:`));
        expect(failure ?? '', `${id} ${scope} ${field}`).toContain(diagnostic);
      }
    }
  });

  it('keeps setup mandatory, advisory reports visible and conditional uploads after tests', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const cases = [
      ['browser-video', 'id: playwright', 'id: playwright\n        if: false'],
      ['browser-reader-panel', 'if: failure()', 'if: success()'],
      ['browser-video', 'if: failure()', 'if: false'],
      ['browser-video', 'test-results/', 'wrong-output/'],
      ['browser-firefox', 'shell: bash', 'shell: sh'],
      [
        'coverage',
        'name: Print coverage summary',
        'name: Print coverage summary\n        if: false'
      ],
      ['coverage', "github.event_name == 'pull_request'", 'always()'],
      ['coverage', 'continue-on-error: true', 'continue-on-error: false'],
      ['coverage', 'coverage/lcov.info', 'wrong-output/'],
      [
        'coverage',
        'name: Upload coverage reports',
        'name: Upload coverage reports\n        if: false'
      ],
      [
        'package',
        'name: Package extension artifacts',
        'name: Package extension artifacts\n        if: false'
      ],
      ['package', 'needs: [static-preflight]', '# needs: [static-preflight]'],
      ['package', 'build/reports/release-summary.json', 'wrong-output/'],
      ['static-reporting-audits', 'id: platform', 'id: platform\n        if: false'],
      ['static-reporting-audits', 'continue-on-error: true', 'continue-on-error: false'],
      ['static-reporting-audits', 'if: always()', 'if: false']
    ];
    for (const [id, needle, replacement] of cases) {
      const block = jobBlock(workflow, id);
      const mutated = workflow.replace(block, () => block.replace(needle, replacement));
      const { failures } = contract.checkCiWorkflowContract({ workflow: mutated });
      expect(failures, id + ' ' + needle).toContainEqual(
        expect.stringContaining('job:' + id + ':')
      );
    }
    const block = jobBlock(workflow, 'browser-video');
    const start = block.indexOf('      - name: Run browser video tests');
    const upload = block.indexOf('      - name: Upload browser video reports');
    const reordered = block.slice(0, start) + block.slice(upload) + block.slice(start, upload);
    const { failures } = contract.checkCiWorkflowContract({
      workflow: workflow.replace(block, () => reordered)
    });
    expect(failures).toContainEqual(expect.stringContaining('job:browser-video:'));
  });

  it('prevents execution overrides inside both setup composites', async () => {
    const contract = await loadContract();
    const nodeAction = read('.github/actions/setup-node-deps/action.yml');
    const playwrightAction = read('.github/actions/setup-playwright/action.yml');
    for (const field of [
      '"if": false',
      'continue-on-error: true',
      'working-directory: elsewhere'
    ]) {
      const result = contract.checkCiWorkflowContract({
        nodeAction: nodeAction.replace('      run:', '      ' + field + '\n      run:'),
        playwrightAction: playwrightAction.replace(
          '      uses:',
          '      ' + field + '\n      uses:'
        )
      });
      expect(result.failures).toContainEqual(expect.stringContaining('setup-node-deps:'));
      expect(result.failures).toContainEqual(expect.stringContaining('setup-playwright:'));
    }
    expect(
      contract.checkCiWorkflowContract({
        playwrightAction: playwrightAction.replace('shell: bash', 'shell: true {0}')
      }).ok
    ).toBe(false);
  });

  it('reads actual YAML commands and rejects inherited defaults and duplicate keys', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const command = '        run: node scripts/verify-preflight.mjs';
    const equivalent = workflow
      .replace('  static-preflight:', '  "static-preflight" :')
      .replace('needs: [static-preflight]', '"needs": ["static-preflight"]')
      .replace(command, '        "run" : node scripts/verify-preflight.mjs # required');
    expect(contract.checkCiWorkflowContract({ workflow: equivalent })).toEqual({
      ok: true,
      failures: []
    });
    const folded = workflow.replace(command, command + '\n          || true');
    expect(contract.checkCiWorkflowContract({ workflow: folded }).failures).toContainEqual(
      expect.stringContaining('job:static-preflight: managed command sequence changed')
    );
    for (const mutation of [
      workflow.replace('jobs:', '"defaults" : { run: { shell: "true {0}" } }\njobs:'),
      workflow.replace(command, command + '\n        "run" : echo skipped')
    ]) {
      expect(contract.checkCiWorkflowContract({ workflow: mutation }).failures).toContainEqual(
        expect.stringContaining('workflow-parse:')
      );
    }
  });

  it('requires a fresh production build and unmasked installed recovery after development smoke', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const block = jobBlock(workflow, 'browser-smoke');
    const recovery = '      - name: Verify installed Chrome recovery and attachment output';
    const build = '      - name: Build Chrome production bundle for recovery';
    expect(block.indexOf(build)).toBeGreaterThan(block.indexOf('test:e2e:browser:smoke'));
    expect(block.indexOf(recovery)).toBeGreaterThan(block.indexOf(build));
    expect(block).toContain('test-results/installed-recovery/');
    for (const mutation of [
      block.replace("if: matrix.shard == 'other'", 'if: false'),
      block.replace("if: matrix.shard == 'other'", "if: matrix.shard == 'reader'"),
      block.replace("if: matrix.shard == 'other'", 'continue-on-error: true'),
      block.replace('build:fast', 'build:dev'),
      block.replace('installedRecovery.config.ts', 'playwright.config.ts'),
      block.replace('shell: bash', 'shell: true {0}'),
      block.replace(build, build + '\n        if: false'),
      block.replace(recovery, recovery + '\n        continue-on-error: true'),
      block.replace(recovery, recovery + '\n        if: false')
    ]) {
      expect(
        contract.checkCiWorkflowContract({ workflow: workflow.replace(block, mutation) }).ok
      ).toBe(false);
    }
  });

  it('locks the sixteen jobs, Ubuntu image, and timeout taxonomy', async () => {
    const contract = await loadContract();
    const parsed = contract.parseCiWorkflowJobs(read('.github/workflows/ci.yml'));
    const expected = [
      ['static-preflight', '60'],
      ['static-release-surface', '30'],
      ['static-generated-artifacts', '30'],
      ['static-style-and-locale', '30'],
      ['static-reporting-audits', '30'],
      ['coverage', '30'],
      ['visual', '60'],
      ['e2e-vitest', '30'],
      ['browser-yaml', '60'],
      ['browser-reader-panel', '60'],
      ['browser-smoke', '60'],
      ['browser-video', '60'],
      ['browser-firefox', '60'],
      ['browser-state', '60'],
      ['browser-architecture', '60'],
      ['package', '35']
    ];

    expect(parsed.order).toEqual(expected.map(([id]) => id));
    expect(
      expected.map(([id]) => [id, parsed.jobs.get(id)?.runsOn, parsed.jobs.get(id)?.timeoutMinutes])
    ).toEqual(expected.map(([id, timeout]) => [id, 'ubuntu-24.04', timeout]));
  });

  it('requires the actual Firefox XPI save path alongside YAML with no release authority or masked step', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const block = jobBlock(workflow, 'browser-firefox');
    const job = contract.parseCiWorkflowJobs(workflow).jobs.get('browser-firefox');
    const runs = job?.steps.slice(1).flatMap((step) => (step.run ? [step.run] : [])) ?? [];
    expect(runs).toHaveLength(8);
    expect(runs[2]).toContain('test:e2e:browser:firefox');
    expect(runs[3]).toContain(
      'isolated-build-v1 -- --run-isolated-build --config-mode standalone-synthetic'
    );
    expect(runs[4]).toContain('firefox-geckodriver-provision-v1');
    expect(runs[5]).toContain('firefox-prepare-v1 -- --config-mode standalone-synthetic');
    expect(runs[6]).toContain('firefox-verify-v1');
    expect(runs[7]).toContain('firefox-smoke-v1');
    expect(block).not.toMatch(/WEB_EXT_API_|owner-public-vars|firefox-submit-v1|secrets\./u);
    for (const mutation of [
      block.replace(
        '      - name: Save and reinstall exact Firefox XPI',
        '      - if: false\n        name: Save and reinstall exact Firefox XPI'
      ),
      block.replace(
        '      - name: Save and reinstall exact Firefox XPI',
        '      - continue-on-error: true\n        name: Save and reinstall exact Firefox XPI'
      ),
      block.replace(
        'PLAYWRIGHT_BROWSERS_PATH: ${{ steps.node.outputs.attempt-root }}/playwright-browsers',
        'PLAYWRIGHT_BROWSERS_PATH: /tmp/shared-firefox'
      ),
      block.replace('if: always()', 'if: failure()'),
      block.replace('--config-mode standalone-synthetic', '--config-mode owner-public-vars')
    ]) {
      expect(
        contract.checkCiWorkflowContract({ workflow: workflow.replace(block, mutation) }).ok
      ).toBe(false);
    }
  });

  it('uses one identical builtin-only bootstrap before checkout in every job', async () => {
    const contract = await loadContract();
    const parsed = contract.parseCiWorkflowJobs(read('.github/workflows/ci.yml'));
    const bootstraps = parsed.order.map((id) => parsed.jobs.get(id)?.steps[0]?.run ?? '');

    expect(new Set(bootstraps).size).toBe(1);
    expect(bootstraps[0]).toContain('$(compgen -e)');
    expect(bootstraps[0]?.match(/\$\((?!\()/gu)).toHaveLength(1);
    expect(bootstraps[0]).toContain('zendio-ci-command-start-v1');
    for (const id of parsed.order) {
      const steps = parsed.jobs.get(id)?.steps ?? [];
      expect(steps[0]?.name, id).toBe('Bootstrap command boundary');
      expect(steps[1]?.uses, id).toBe(checkoutUseWithComment);
    }
  });

  it('owns dependency and browser installation without cache or shell interpolation', () => {
    const nodeAction = read('.github/actions/setup-node-deps/action.yml');
    const playwrightAction = read('.github/actions/setup-playwright/action.yml');

    expect(nodeAction).toContain('package-manager-cache: false');
    expect(nodeAction).toContain('github-ci-install-v1');
    expect(nodeAction).toContain('attempt-root:');
    expect(playwrightAction).toContain(
      'playwright-host-deps-platform-v1 -- chromium-with-host-deps'
    );
    expect(playwrightAction).toContain('playwright-browser-install-v1 -- chromium-with-host-deps');
    expect(playwrightAction).toContain('playwright-browsers-path:');
    expect(`${nodeAction}\n${playwrightAction}`).not.toMatch(
      /actions\/cache|^\s*cache:|run:\s+(?:npm|npx)\b|GITHUB_ENV|\$\{\{\s*inputs\./imu
    );
  });

  it('routes every repository run step through the fixed Node boundary', async () => {
    const contract = await loadContract();
    const parsed = contract.parseCiWorkflowJobs(read('.github/workflows/ci.yml'));

    for (const job of parsed.jobs.values()) {
      for (const step of job.steps.slice(1)) {
        if (step.run) expect(step.run, `${job.id}:${step.name ?? ''}`).toMatch(/^node /u);
      }
    }
    expect(read('.github/workflows/ci.yml')).not.toMatch(
      /actions\/cache|^\s*cache:|GITHUB_ENV|\bnpx\b|\bpnpx\b|\bnpm exec\b/imu
    );
  });

  it('locks both G00 browser jobs to one setup, four outputs, one route, and failure artifacts', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const parsed = contract.parseCiWorkflowJobs(workflow);
    const jobs = [
      {
        id: 'browser-state',
        name: 'Browser state flow (${{ matrix.shard }})',
        command:
          'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:state',
        artifact: 'browser-state-reports-${{ matrix.shard }}'
      },
      {
        id: 'browser-architecture',
        name: 'Browser architecture flow',
        command:
          'node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:architecture',
        artifact: 'browser-architecture-reports'
      }
    ];

    for (const expected of jobs) {
      const job = parsed.jobs.get(expected.id);
      const block = jobBlock(workflow, expected.id);
      expect(job).toMatchObject({
        name: expected.name,
        runsOn: 'ubuntu-24.04',
        timeoutMinutes: '60'
      });
      expect(job?.needs).toBeUndefined();
      expect(job?.if).toBeUndefined();
      expect(job?.continueOnError).toBeUndefined();
      expect(
        job?.steps.filter((step) => step.uses === './.github/actions/setup-playwright')
      ).toEqual([expect.objectContaining({ id: 'playwright' })]);
      expect(job?.steps.filter((step) => step.run === expected.command)).toHaveLength(1);
      expect(job?.steps.find((step) => step.run === expected.command)?.if).toBeUndefined();
      expect(job?.steps.find((step) => step.uses === uploadArtifactUseWithComment)).toMatchObject({
        if: 'failure()',
        with: {
          name: expected.artifact,
          path: 'test-results/',
          'if-no-files-found': 'ignore'
        }
      });
      for (const output of [
        'ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: ${{ steps.playwright.outputs.attempt-root }}',
        'PLAYWRIGHT_BROWSERS_PATH: ${{ steps.playwright.outputs.playwright-browsers-path }}',
        'NPM_CONFIG_USERCONFIG: ${{ steps.playwright.outputs.npm-userconfig }}',
        'NPM_CONFIG_GLOBALCONFIG: ${{ steps.playwright.outputs.npm-globalconfig }}'
      ]) {
        expect(
          block.match(new RegExp(output.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'gu'))
        ).toHaveLength(1);
      }
      expect(block).not.toMatch(
        /\b(?:needs|continue-on-error):|GITHUB_ENV|\bnpx\b|\bnpm exec\b/imu
      );
      expect(block.match(/\bmatrix:/gu) ?? []).toHaveLength(
        expected.id === 'browser-state' ? 1 : 0
      );
    }
  });

  it('requires every state and smoke shard with dedicated output and no step override', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const jobs = ['browser-smoke', 'browser-state'];
    const binding = 'ZENDIO_RECOVERY_SHARD: ${{ matrix.shard }}';
    for (const edit of [
      (block: string) => block.replace('reader, video, other', 'reader, reader, other'),
      (block: string) => block.replace('reader, video, other', 'reader, video'),
      (block: string) => block.replace('fail-fast: false', 'fail-fast: true'),
      (block: string) => block.replace(binding, 'ZENDIO_RECOVERY_SHARD: reader'),
      (block: string) => block.replace('-reports-${{ matrix.shard }}', '-reports')
    ]) {
      let broken = workflow;
      for (const id of jobs) {
        const block = jobBlock(workflow, id);
        broken = broken.replace(block, () => edit(block));
      }
      const { failures } = contract.checkCiWorkflowContract({ workflow: broken });
      for (const id of jobs) expect(failures).toContainEqual(expect.stringContaining('job:' + id));
    }
    const override = workflow.replace(
      '      - name: Run browser state tests\n        env:',
      '      - name: Run browser state tests\n        env:\n          ZENDIO_RECOVERY_SHARD: reader'
    );
    expect(contract.checkCiWorkflowContract({ workflow: override }).ok).toBe(false);
  });

  it('wires one unmasked ownership check into Static preflight without browser execution', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const job = contract.parseCiWorkflowJobs(workflow).jobs.get('static-preflight');
    const steps = job?.steps ?? [];
    const ownershipSteps = steps.filter(
      (step) =>
        step.name === 'Verify canonical test suite ownership' ||
        step.run?.includes('audit:test-suite-ownership')
    );

    expect(ownershipSteps).toEqual([
      {
        name: 'Verify canonical test suite ownership',
        env: '',
        run: 'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:test-suite-ownership:check'
      }
    ]);
    const topologyIndex = steps.findIndex((step) => step.name === 'Verify CI workflow topology');
    const ownershipIndex = steps.findIndex(
      (step) => step.name === 'Verify canonical test suite ownership'
    );
    const preflightIndex = steps.findIndex((step) => step.name === 'Verify preflight baseline');
    expect(topologyIndex).toBeGreaterThan(-1);
    expect(ownershipIndex).toBe(topologyIndex + 1);
    expect(preflightIndex).toBeGreaterThan(ownershipIndex);
    expect(jobBlock(workflow, 'static-preflight')).not.toMatch(
      /test:e2e:browser:(?:state|architecture)/u
    );
  });

  it('requires the type budget and a fresh production graph before checking source ownership', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const graph = 'audit:build-graph:report';
    const source = 'audit:non-production-source:check';
    const budget = 'lint:type-any:ratchet';
    const dependencies = 'tools/report-dependency-cruiser-coverage.mjs';
    const release = jobBlock(workflow, 'static-release-surface');
    expect(release.indexOf(graph)).toBeGreaterThan(-1);
    expect(release.indexOf(source)).toBeGreaterThan(release.indexOf(graph));
    expect(jobBlock(workflow, 'static-style-and-locale')).toContain(budget);
    expect(release).toContain('--profile node-script-standard-v1 -- ' + dependencies);
    for (const command of [graph, source, budget, dependencies]) {
      const mutated = workflow.replace(/^( +)run: node .*$/gmu, (line, indent: string) =>
        line.endsWith(' -- ' + command) ? indent + 'continue-on-error: true\n' + line : line
      );
      expect(contract.checkCiWorkflowContract({ workflow: mutated }).failures).toContainEqual(
        expect.stringContaining('continue-on-error')
      );
    }
    const replay = workflow.replace(dependencies, dependencies + ' --input-json saved.json');
    expect(contract.checkCiWorkflowContract({ workflow: replay }).failures).toContainEqual(
      expect.stringContaining('job:static-release-surface: managed command sequence changed')
    );
    const reordered = workflow.replace(
      /audit:(?:build-graph:report|non-production-source:check)/gu,
      (match) => (match === graph ? source : graph)
    );
    expect(contract.checkCiWorkflowContract({ workflow: reordered }).failures).toContainEqual(
      expect.stringContaining('job:static-release-surface: managed command sequence changed')
    );
  });

  it('requires a single unmasked static preflight for catalog drift', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const block = jobBlock(workflow, 'static-preflight');
    const job = '    name: Static preflight';
    const step = '      - name: Verify preflight baseline';
    const command = 'node scripts/verify-preflight.mjs';
    const duplicate =
      'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- i18n:catalog:check';
    const steps = contract.parseCiWorkflowJobs(workflow).jobs.get('static-preflight')?.steps;
    expect(steps?.filter(({ run }) => run === command)).toHaveLength(1);
    expect(steps?.filter(({ run }) => run?.includes('i18n:catalog:check'))).toEqual([]);

    for (const mutation of [
      block.replace(job, job + '\n    if: false'),
      block.replace(job, job + '\n    continue-on-error: true'),
      block.replace(step, step + '\n        if: false'),
      block.replace(step, step + '\n        continue-on-error: true'),
      block.replace('        run: ' + command, ''),
      block.replace(command, duplicate),
      block.replace(step, '      - run: ' + duplicate + '\n' + step)
    ]) {
      const result = contract.checkCiWorkflowContract({
        workflow: workflow.replace(block, mutation)
      });
      expect(result.failures.join('\n')).toContain('job:static-preflight');
    }
  });

  it('rejects missing, duplicated or redirected preflight catalog checks', async () => {
    const contract = await loadContract();
    const { tasks } = createPreflightTaskGraph();
    const others = tasks.filter((task) => task.id !== 'i18n-catalog-check');
    for (const preflightTasks of [
      others,
      [...tasks, ...tasks.filter((task) => task.id === 'i18n-catalog-check')],
      tasks.map((task) =>
        task.id === 'i18n-catalog-check' ? { ...task, profile: 'npm-script-quick-v1' } : task
      ),
      tasks.map((task) =>
        task.id === 'i18n-catalog-check' ? { ...task, args: ['i18n:lint'] } : task
      )
    ]) {
      const result = contract.checkCiWorkflowContract({ preflightTasks });
      expect(result.failures.join('\n')).toContain('job:static-preflight');
    }
  });

  it('runs the static gates and built chunk contract before the final supply-chain gate', async () => {
    const contract = await loadContract();
    const workflow = read('.github/workflows/ci.yml');
    const parsed = contract.parseCiWorkflowJobs(workflow);
    const preflight = parsed.jobs.get('static-preflight');
    const steps = preflight?.steps ?? [];
    const expectedSuffix = [
      [
        'Verify UI production ownership',
        'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:ui-production-ownership:check'
      ],
      [
        'Build production bundle for CSS ownership',
        'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast'
      ],
      [
        'Verify built chunk contracts',
        'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:build:report'
      ],
      [
        'Verify content CSS packs',
        'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:content-css-packs:check'
      ],
      [
        'Verify design token alignment',
        'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:design-tokens:check'
      ],
      [
        'Verify active document governance',
        'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:active-documents:check'
      ],
      [
        'Verify immutable GitHub Actions supply chain',
        'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:github-actions-supply-chain:check'
      ]
    ];
    const preflightIndex = steps.findIndex(
      (step) => step.run === 'node scripts/verify-preflight.mjs'
    );

    expect(preflightIndex).toBeGreaterThan(-1);
    expect(steps.slice(preflightIndex + 1).map((step) => [step.name, step.run])).toEqual(
      expectedSuffix
    );
    for (const [name, run] of expectedSuffix) {
      expect(steps.filter((step) => step.name === name || step.run === run)).toEqual([
        expect.objectContaining({ name, run })
      ]);
      const step = steps.find((candidate) => candidate.run === run);
      expect(step?.if).toBeUndefined();
      expect(step?.continueOnError).toBeUndefined();
    }
    const runs = steps.flatMap((step) => (step.run ? [step.run] : []));
    expect(runs.some((run) => run.includes('audit:performance:report'))).toBe(false);
    expect(runs.some((run) => /\bquality\b/u.test(run))).toBe(false);

    const styleSteps = parsed.jobs
      .get('static-style-and-locale')
      ?.steps.filter(
        (step) => step.name === 'Lint Options CSS' || step.run?.includes('css-selector-v1')
      );
    expect(styleSteps).toEqual([
      {
        name: 'Lint Options CSS',
        env: '',
        run: 'node scripts/run-bounded-command.mjs --profile css-selector-v1 -- "src/options/**/*.css" "src/onboarding/**/*.css" "src/ui/**/*.css"'
      }
    ]);
  });

  describe('CI workflow and setup mutations', { meta: { watch: 'workflow-mutations' } }, () => {
    const workflow = read('.github/workflows/ci.yml');
    const nodeAction = read('.github/actions/setup-node-deps/action.yml');
    const playwrightAction = read('.github/actions/setup-playwright/action.yml');
    const mutations = [
      {
        name: 'a floating Ubuntu runner',
        workflow: workflow.replace('runs-on: ubuntu-24.04', 'runs-on: ubuntu-latest')
      },
      {
        name: 'a shorter job timeout',
        workflow: workflow.replace('timeout-minutes: 60', 'timeout-minutes: 59')
      },
      {
        name: 'a compound preflight command',
        workflow: workflow.replace(
          'node scripts/verify-preflight.mjs',
          'node scripts/verify-preflight.mjs && true'
        )
      },
      {
        name: 'env in place of the builtin bootstrap',
        workflow: workflow.replace('$(compgen -e)', '$(env)')
      },
      {
        name: 'a dependency cache step',
        nodeAction: `${nodeAction}\n    - uses: actions/cache@v4\n`
      },
      {
        name: 'an interpolated browser profile',
        playwrightAction: playwrightAction.replace(
          'chromium-with-host-deps',
          '${{ inputs.browser-profile }}'
        )
      },
      {
        name: 'a renamed browser state job',
        workflow: workflow.replace('name: Browser state flow', 'name: Browser state aggregate')
      },
      {
        name: 'a renamed Vitest integration job',
        workflow: workflow.replace('name: E2E Vitest', 'name: Optional integration tests')
      },
      {
        name: 'the architecture suite in the state job',
        workflow: workflow.replace('test:e2e:browser:state', 'test:e2e:browser:architecture')
      },
      {
        name: 'a caller-selected Playwright attempt root',
        workflow: workflow.replace(
          'ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: ${{ steps.playwright.outputs.attempt-root }}',
          'ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: /tmp/caller-selected'
        )
      },
      {
        name: 'an optional browser state job',
        workflow: workflow.replace(
          '  browser-state:\n    name: Browser state flow (${{ matrix.shard }})',
          '  browser-state:\n    name: Browser state flow (${{ matrix.shard }})\n    continue-on-error: true'
        )
      },
      {
        name: 'a renamed browser state artifact',
        workflow: workflow.replace('name: browser-state-reports', 'name: browser-state-optional')
      },
      {
        name: 'a renamed test ownership check',
        workflow: workflow.replace(
          'name: Verify canonical test suite ownership',
          'name: Report canonical test suite ownership'
        )
      },
      {
        name: 'a report-only test ownership command',
        workflow: workflow.replace(
          'audit:test-suite-ownership:check',
          'audit:test-suite-ownership:report'
        )
      },
      {
        name: 'a disabled test ownership check',
        workflow: workflow.replace(
          '      - name: Verify canonical test suite ownership\n',
          '      - name: Verify canonical test suite ownership\n        if: false\n'
        )
      },
      {
        name: 'a compound test ownership command',
        workflow: workflow.replace(
          'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:test-suite-ownership:check',
          'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:test-suite-ownership:check && true'
        )
      },
      {
        name: 'a report-only UI ownership command',
        workflow: workflow.replace(
          'audit:ui-production-ownership:check',
          'audit:ui-production-ownership:report'
        )
      },
      {
        name: 'UI ownership verification before the build',
        workflow: workflow
          .replace(
            'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:ui-production-ownership:check',
            '__G01_TEMP_COMMAND__'
          )
          .replace(
            'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast',
            'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:ui-production-ownership:check'
          )
          .replace(
            '__G01_TEMP_COMMAND__',
            'node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast'
          )
      },
      {
        name: 'an optional design token check',
        workflow: workflow.replace(
          '      - name: Verify design token alignment\n',
          '      - name: Verify design token alignment\n        continue-on-error: true\n'
        )
      },
      {
        name: 'a performance report replacing the document check',
        workflow: workflow.replace(
          'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:active-documents:check',
          'node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:performance:report'
        )
      },
      {
        name: 'an optional supply chain check',
        workflow: workflow.replace(
          '      - name: Verify immutable GitHub Actions supply chain\n',
          '      - name: Verify immutable GitHub Actions supply chain\n        continue-on-error: true\n'
        )
      },
      {
        name: 'missing onboarding CSS coverage',
        workflow: workflow.replace(
          'node scripts/run-bounded-command.mjs --profile css-selector-v1 -- "src/options/**/*.css" "src/onboarding/**/*.css" "src/ui/**/*.css"',
          'node scripts/run-bounded-command.mjs --profile css-selector-v1 -- "src/options/**/*.css" "src/ui/**/*.css"'
        )
      }
    ];

    it.each(mutations)('rejects $name', async ({ name, ...mutation }) => {
      const contract = await loadContract();
      const result = contract.checkCiWorkflowContract(mutation);
      expect(result.ok, name).toBe(false);
      expect(result.failures.length, name).toBeGreaterThan(0);
    });
  });

  it('wires the protected Firefox release auditor into the ordinary CI contract', async () => {
    const contract = await loadContract();
    const firefox = read('.github/workflows/release-firefox-amo.yml');

    expect(contract.checkCiWorkflowContract({ firefoxReleaseWorkflow: firefox })).toEqual({
      ok: true,
      failures: []
    });
    const mutated = firefox.replace('digest-mismatch: error', 'digest-mismatch: warn');
    const result = contract.checkCiWorkflowContract({ firefoxReleaseWorkflow: mutated });
    expect(result.ok).toBe(false);
    expect(result.failures.join('\n')).toContain('firefox-release-contract');
  });
});
