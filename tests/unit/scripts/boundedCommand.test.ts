import { ChildProcess, spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { PassThrough } from 'node:stream';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveCommandProfile } from '../../../scripts/config/commandBoundaryProfiles.mjs';
import {
  readCanonicalCommandRequest,
  runBoundedCommand,
  startBoundedCommand
} from '../../../scripts/utils/boundedCommand.mjs';
import {
  type RequestValue,
  canonicalJsonBytes,
  cleanEnvironment,
  temporaryRoot,
  spawnAfter
} from './commandBoundaryFixtures';

async function waitForActiveChild(
  handle: ReturnType<typeof startBoundedCommand>,
  previous: ReturnType<typeof startBoundedCommand>['child'] = null
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const child = handle.child;
    if (child && child !== previous) return child;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  throw new Error('TEST_ACTIVE_CHILD_NOT_OBSERVED');
}

function writeRequest(
  root: string,
  value: Record<string, RequestValue>,
  { canonical = true, mode = 0o600 }: { canonical?: boolean; mode?: number } = {}
): string {
  const request = join(root, 'command-request.json');
  const bytes = canonical
    ? canonicalJsonBytes(value)
    : Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
  writeFileSync(request, bytes, { mode });
  chmodSync(request, mode);
  return request;
}

describe('bounded command ownership', () => {
  it('passes only named recovery shards to State and installed checks, never migration', () => {
    const installed = ['test', '--config=tests/e2e/performance/installedRecovery.config.ts'];
    const state = ['test:e2e:browser:state'];
    const migration = ['test:e2e:browser:smoke'];
    const environment = cleanEnvironment({ ZENDIO_RECOVERY_SHARD: 'reader' });
    const selected = resolveCommandProfile('npm-script-browser-v1', state, { environment });
    expect(selected.env.ZENDIO_RECOVERY_SHARD).toBe('reader');
    expect(
      resolveCommandProfile('playwright-v1', installed, { environment }).env.ZENDIO_RECOVERY_SHARD
    ).toBe('reader');
    expect(
      resolveCommandProfile('npm-script-browser-v1', migration, { environment }).env
    ).not.toHaveProperty('ZENDIO_RECOVERY_SHARD');
    expect(() =>
      resolveCommandProfile('playwright-v1', installed, {
        environment: cleanEnvironment({ ZENDIO_RECOVERY_SHARD: 'not-a-shard' })
      })
    ).toThrow('RECOVERY_SHARD_INVALID');
    expect(() =>
      resolveCommandProfile('playwright-v1', installed, {
        environment: cleanEnvironment({ GITHUB_ACTIONS: 'true', GITHUB_JOB: 'browser-smoke' })
      })
    ).toThrow('RECOVERY_SHARD_INVALID');
  });

  it('limits signed replay seeds and history counts to the draft model invocation', () => {
    const args = [
      'run',
      '--config',
      'vitest.unit.config.ts',
      'tests/unit/background/sessionDraftSequence.test.ts'
    ];
    const replay = { ZENDIO_MODEL_SEED: '-2147483648', ZENDIO_MODEL_RUNS: '1024' };
    const environment = cleanEnvironment(replay);
    expect(resolveCommandProfile('vitest-v1', args, { environment }).env).toMatchObject(replay);
    const full = resolveCommandProfile('vitest-v1', args.slice(0, 3), { environment });
    expect(full.env).not.toHaveProperty('ZENDIO_MODEL_RUNS');
    expect(full.env).not.toHaveProperty('ZENDIO_MODEL_SEED');
    for (const invalid of [
      { ZENDIO_MODEL_RUNS: '11' },
      { ZENDIO_MODEL_RUNS: '1025' },
      { ZENDIO_MODEL_RUNS: '12.5' },
      { ZENDIO_MODEL_SEED: '2147483648' },
      { ZENDIO_MODEL_SEED: '0\n' }
    ]) {
      expect(() =>
        resolveCommandProfile('vitest-v1', args, {
          environment: { ...environment, ...invalid }
        })
      ).toThrow('MODEL_ARGUMENT_INVALID');
    }
  });

  it('accepts only canonical private request bytes with the closed two-field schema', () => {
    const root = temporaryRoot();
    writeRequest(root, { arguments: ['success', 'request-ok'], profileId: 'fixture-v1' });
    expect(
      readCanonicalCommandRequest(cleanEnvironment({ ZENDIO_COMMAND_ATTEMPT_ROOT: root }))
    ).toMatchObject({
      profileId: 'fixture-v1',
      arguments: ['success', 'request-ok'],
      root: realpathSync(root)
    });
  });

  it('rejects duplicate, unknown, noncanonical, oversized, wrong-mode, linked, and symlink requests', () => {
    const cases: Array<(root: string) => void> = [
      (root) =>
        writeFileSync(
          join(root, 'command-request.json'),
          '{"arguments":[],"profileId":"fixture-v1","profileId":"fixture-v1"}\n',
          { mode: 0o600 }
        ),
      (root) =>
        writeRequest(root, { arguments: ['success'], extra: true, profileId: 'fixture-v1' }),
      (root) =>
        writeRequest(
          root,
          { profileId: 'fixture-v1', arguments: ['success'] },
          { canonical: false }
        ),
      (root) =>
        writeFileSync(join(root, 'command-request.json'), Buffer.alloc(70 * 1024, 0x20), {
          mode: 0o600
        }),
      (root) =>
        writeRequest(root, { arguments: ['success'], profileId: 'fixture-v1' }, { mode: 0o644 }),
      (root) => {
        const request = writeRequest(root, { arguments: ['success'], profileId: 'fixture-v1' });
        linkSync(request, join(root, 'alias.json'));
      },
      (root) => {
        const target = join(root, 'target.json');
        writeFileSync(
          target,
          canonicalJsonBytes({ arguments: ['success'], profileId: 'fixture-v1' }),
          { mode: 0o600 }
        );
        symlinkSync(target, join(root, 'command-request.json'));
      }
    ];

    for (const prepare of cases) {
      const root = temporaryRoot();
      prepare(root);
      expect(() =>
        readCanonicalCommandRequest(cleanEnvironment({ ZENDIO_COMMAND_ATTEMPT_ROOT: root }))
      ).toThrow();
    }
  });

  it('keeps shell metacharacters literal and rejects response/traversal paths', async () => {
    const root = temporaryRoot();
    const marker = join(root, 'should-not-exist');
    const token = `$(touch ${marker})`;
    const result = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['success', token] },
      { environment: cleanEnvironment() }
    );
    expect(result.ok).toBe(true);
    expect(result.output.stdout.text).toBe(token);
    expect(() =>
      resolveCommandProfile('vitest-v1', ['run', '@args'], { environment: cleanEnvironment() })
    ).toThrow();
    expect(() =>
      resolveCommandProfile('node-script-standard-v1', ['../escape.mjs'], {
        environment: cleanEnvironment()
      })
    ).toThrow();
  });

  it('isolates FD3/4/5 and closes parent FD25 without allocating a TTY', async () => {
    const root = temporaryRoot();
    const descriptors: number[] = [];
    try {
      while ((descriptors.at(-1) ?? -1) < 64) {
        descriptors.push(openSync(join(root, `fd-${descriptors.length}`), 'w'));
      }
      expect(() => fstatSync(25)).not.toThrow();
      const result = await runBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['descriptors'] },
        { environment: cleanEnvironment() }
      );
      expect(result.ok).toBe(true);
      const open = result.output.stdout.text
        .match(/^stdout:([^;]+)/u)?.[1]
        .split(',')
        .map(Number);
      expect(open).toEqual(expect.arrayContaining([0, 1, 2, 3, 4, 5]));
      expect(open).not.toContain(25);
      expect(result.output.stdout.text).toContain('tty:false,false,false,false,false,false');
      expect(result.output.stderr.text).toBe('stderr');
      expect(result.output.fd4.text).toBe('fd4:fd3-input');
      expect(result.output.fd5.text).toBe('fd5');
    } finally {
      for (const fd of descriptors) closeSync(fd);
    }
  });

  it('preserves exact nonzero exit and signal outcomes', async () => {
    const failed = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['exit', '7'] },
      { environment: cleanEnvironment() }
    );
    const signalled = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['signal', 'SIGTERM'] },
      { environment: cleanEnvironment() }
    );
    expect(failed).toMatchObject({
      ok: false,
      terminalReason: 'nonzero',
      exitCode: 7,
      signal: null
    });
    expect(signalled).toMatchObject({
      ok: false,
      terminalReason: 'signal',
      exitCode: null,
      signal: 'SIGTERM'
    });
    expect(Object.isFrozen(failed)).toBe(true);
    expect(Object.isFrozen(failed.output)).toBe(true);
  });

  it('owns timeout, TERM-ignore escalation, held-pipe drain, and output overflow', async () => {
    const environment = cleanEnvironment();
    const timeout = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['delay', '2000'] },
      { environment }
    );
    const ignored = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['ignore-term', '5000'] },
      { environment }
    );
    const held = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['hold-pipe', '5000'] },
      { environment }
    );
    const overflow = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['overflow', 'o', '70000'] },
      { environment }
    );
    expect(timeout).toMatchObject({
      ok: false,
      terminalReason: 'timeout',
      closeObserved: true,
      pipeDrainObserved: true
    });
    expect(ignored.escalation.map((entry) => entry.signal)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(held).toMatchObject({ ok: false, closeObserved: true, pipeDrainObserved: true });
    expect(overflow).toMatchObject({ ok: false, terminalReason: 'output-overflow' });
    expect(overflow.output.stdout).toMatchObject({ bytes: 70000, overflow: true });
  });

  it.skipIf(process.platform === 'win32')(
    'keeps overflow failure and waits for real close and drain after TERM is denied',
    async () => {
      const environment = cleanEnvironment();
      const stdout = new PassThrough();
      const child = new ChildProcess();
      Object.defineProperties(child, {
        pid: { value: 12345 },
        stdout: { value: stdout }
      });
      const signalProcessGroup = vi.fn(() => {
        throw Object.assign(new Error('signal denied'), { code: 'EPERM' });
      });
      const handle = startBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['success'] },
        { environment, spawnOperation: () => child, signalProcessGroup }
      );
      expect(() => stdout.write(Buffer.alloc(70000))).not.toThrow();
      let settled = false;
      void handle.completion.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);

      child.emit('exit', 0, null);
      const drained = new Promise<void>((resolve) => stdout.once('end', resolve));
      stdout.end();
      await drained;
      child.emit('close', 0, null);
      expect(await handle.completion).toMatchObject({
        ok: false,
        terminalReason: 'output-overflow',
        exitCode: 0,
        escalation: [{ signal: 'SIGTERM', delivered: false, errorCode: 'EPERM' }],
        closeObserved: true,
        pipeDrainObserved: true
      });
      expect(signalProcessGroup.mock.calls).toEqual([[-12345, 'SIGTERM']]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'reports a bounded cleanup failure after denied TERM and KILL without pretending to drain',
    async () => {
      const environment = cleanEnvironment();
      const stdout = new PassThrough();
      const child = new ChildProcess();
      Object.defineProperties(child, {
        pid: { value: 12345 },
        stdout: { value: stdout }
      });
      const signalProcessGroup = vi.fn(() => {
        throw Object.assign(new Error('signal denied'), { code: 'EPERM' });
      });
      const spec = resolveCommandProfile('fixture-v1', ['success'], { environment });
      const handle = startBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['success'] },
        {
          environment,
          spawnOperation: () => child,
          signalProcessGroup,
          resolveProfile: () => ({ ...spec, limits: { ...spec.limits, termMs: 1, killMs: 1 } })
        }
      );
      expect(handle.cancel()).toBe(true);
      expect(await handle.completion).toMatchObject({
        ok: false,
        terminalReason: 'cancelled',
        escalation: [
          { signal: 'SIGTERM', delivered: false, errorCode: 'EPERM' },
          { signal: 'SIGKILL', delivered: false, errorCode: 'EPERM' }
        ],
        cleanupTimedOut: true,
        closeObserved: false,
        pipeDrainObserved: false
      });
      expect(stdout.destroyed).toBe(true);
      expect(signalProcessGroup.mock.calls).toEqual([
        [-12345, 'SIGTERM'],
        [-12345, 'SIGKILL']
      ]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'does not reuse a disappeared process group ID for escalation',
    async () => {
      const environment = cleanEnvironment();
      const child = new ChildProcess();
      Object.defineProperty(child, 'pid', { value: 12345 });
      const signalProcessGroup = vi.fn(() => {
        throw Object.assign(new Error('group disappeared'), { code: 'ESRCH' });
      });
      const spec = resolveCommandProfile('fixture-v1', ['success'], { environment });
      const handle = startBoundedCommand(
        { profileId: 'fixture-v1', arguments: ['success'] },
        {
          environment,
          spawnOperation: () => child,
          signalProcessGroup,
          resolveProfile: () => ({ ...spec, limits: { ...spec.limits, termMs: 1, killMs: 1 } })
        }
      );
      expect(handle.cancel()).toBe(true);
      expect(await handle.completion).toMatchObject({
        ok: false,
        escalation: [{ signal: 'SIGTERM', delivered: false }],
        closeObserved: false
      });
      expect(signalProcessGroup.mock.calls).toEqual([[-12345, 'SIGTERM']]);
    }
  );

  it('delegates cancellation to the active runtime guard and waits for real close and drain', async () => {
    const environment = cleanEnvironment();
    const guardSpec = resolveCommandProfile('fixture-v1', ['ignore-term', '5000'], {
      environment
    });
    const leafSpec = resolveCommandProfile('fixture-v1', ['success', 'leaf-must-not-start'], {
      environment
    });
    let signalReady = () => {};
    const guardReady = new Promise<void>((resolveReady) => {
      signalReady = resolveReady;
    });
    const handle = startBoundedCommand(
      { profileId: 'vitest-v1', arguments: ['run'] },
      {
        environment,
        spawnOperation: spawnAfter(
          () => {},
          undefined,
          (child) => {
            let output = '';
            child.stdout?.on('data', (chunk: Buffer) => {
              output += chunk.toString();
              if (output.includes('term-handler-ready\n')) signalReady();
            });
          }
        ),
        resolveProfile(profileId) {
          return {
            ...(profileId === 'vitest-v1' ? leafSpec : guardSpec),
            profileId
          };
        }
      }
    );

    const guardChild = await waitForActiveChild(handle);
    await Promise.race([
      guardReady,
      handle.completion.then(() => {
        throw new Error('TEST_GUARD_EXITED_BEFORE_READY');
      })
    ]);
    expect(handle.cancel('cancelled')).toBe(true);
    const result = await handle.completion;

    expect(guardChild.pid).toBeGreaterThan(1);
    expect(handle.child).toBeNull();
    expect(result).toMatchObject({
      ok: false,
      terminalReason: 'cancelled',
      cancelled: true,
      signal: 'SIGKILL',
      closeObserved: true,
      pipeDrainObserved: true
    });
    expect(result.escalation.map((entry) => entry.signal)).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it.each(['vitest-v1', 'playwright-v1'])(
    'delegates cancellation to the active %s leaf without allowing late success',
    async (profileId) => {
      const environment = cleanEnvironment();
      const guardSpec = resolveCommandProfile('fixture-v1', ['delay', '100'], {
        environment
      });
      const leafSpec = resolveCommandProfile('fixture-v1', ['ignore-term', '5000'], {
        environment
      });
      const handle = startBoundedCommand(
        {
          profileId,
          arguments: profileId === 'vitest-v1' ? ['run'] : ['test']
        },
        {
          environment,
          resolveProfile(resolvedProfileId) {
            return {
              ...(resolvedProfileId === 'node-script-standard-v1' ? guardSpec : leafSpec),
              profileId: resolvedProfileId
            };
          }
        }
      );

      const guardChild = await waitForActiveChild(handle);
      const leafChild = await waitForActiveChild(handle, guardChild);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      expect(handle.cancel('root-deadline')).toBe(true);
      const result = await handle.completion;

      expect(leafChild.pid).not.toBe(guardChild.pid);
      expect(handle.child).toBeNull();
      expect(result).toMatchObject({
        ok: false,
        terminalReason: 'root-deadline',
        cancelled: true,
        closeObserved: true,
        pipeDrainObserved: true
      });
      expect(['SIGTERM', 'SIGKILL']).toContain(result.signal);
      expect(result.escalation[0]).toMatchObject({ signal: 'SIGTERM', delivered: true });
    }
  );

  it('latches cancellation between real sequence phases and prevents later admission', async () => {
    const environment = cleanEnvironment();
    const phaseSpec = resolveCommandProfile('fixture-v1', ['delay', '100'], {
      environment
    });
    const compositeSpec = {
      ...phaseSpec,
      profileId: 'stitch-secondary-v1',
      composite: 'stitch-secondary-v1'
    };
    const resolvedProfiles: string[] = [];
    const handle = startBoundedCommand(
      { profileId: 'stitch-secondary-v1', arguments: [] },
      {
        environment,
        resolveProfile(profileId) {
          resolvedProfiles.push(profileId);
          return profileId === 'stitch-secondary-v1' ? compositeSpec : { ...phaseSpec, profileId };
        }
      }
    );

    const firstPhaseChild = await waitForActiveChild(handle);
    firstPhaseChild.prependOnceListener('close', () => handle.cancel('parent-signal'));
    const result = await handle.completion;

    expect(resolvedProfiles).toEqual(['stitch-secondary-v1', 'node-script-standard-v1']);
    expect(handle.child).toBeNull();
    expect(result).toMatchObject({
      ok: false,
      terminalReason: 'parent-signal',
      cancelled: true,
      closeObserved: true,
      pipeDrainObserved: true
    });
    expect(result.output.stdout.text).toBe('late-success');
  });

  it('reports a synchronous spawn failure without leaking signal listeners', async () => {
    const before = {
      SIGINT: process.listenerCount('SIGINT'),
      SIGTERM: process.listenerCount('SIGTERM')
    };
    const base = resolveCommandProfile('fixture-v1', ['success'], {
      environment: cleanEnvironment()
    });
    const result = await runBoundedCommand(
      { profileId: 'fixture-v1', arguments: ['success'] },
      {
        environment: cleanEnvironment(),
        resolveProfile: () => ({ ...base, executable: '/definitely/missing/zendio-command' })
      }
    );
    expect(result).toMatchObject({ ok: false, terminalReason: 'spawn-error' });
    expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);
    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM);
  });

  it('runs the literal external helper from one canonical request file', () => {
    const root = temporaryRoot();
    writeRequest(root, { arguments: ['success', 'external-ok'], profileId: 'fixture-v1' });
    const result = spawnSync(process.execPath, ['scripts/run-bounded-command.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: cleanEnvironment({ ZENDIO_COMMAND_ATTEMPT_ROOT: root })
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('external-ok');
    expect(result.stderr).toBe('');
  });

  it('publishes CI install outputs only after the bounded child succeeds', async () => {
    const root = temporaryRoot();
    const output = join(root, 'github-output');
    writeFileSync(output, '', { mode: 0o600 });
    chmodSync(output, 0o600);
    const base = resolveCommandProfile('fixture-v1', ['success', 'installed'], {
      environment: cleanEnvironment()
    });
    const result = await runBoundedCommand(
      { profileId: 'github-ci-install-v1', arguments: [] },
      {
        environment: cleanEnvironment(),
        resolveProfile: () => ({
          ...base,
          profileId: 'github-ci-install-v1',
          ciInstallOutputs: {
            path: output,
            lines: ['attempt-root=/private/attempt', 'npm-userconfig=/private/userconfig']
          }
        })
      }
    );

    expect(result.ok).toBe(true);
    expect(readFileSync(output, 'utf8')).toBe(
      'attempt-root=/private/attempt\nnpm-userconfig=/private/userconfig\n'
    );
  });

  it('keeps the tracked hook target on the invariant boundary route', () => {
    expect(readFileSync(resolve('.husky/pre-commit'), 'utf8')).toBe(
      '#!/usr/bin/env sh\nnode scripts/run-bounded-command.mjs --profile lint-staged-hook-v1\n'
    );
  });
});
