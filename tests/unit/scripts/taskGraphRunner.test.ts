import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

function runModuleScenario<T>(source: string, schema: z.ZodType<T>): T {
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: process.cwd(),
    encoding: 'utf8'
  });
  return schema.parse(JSON.parse(output));
}

describe('bounded task graph runner', () => {
  it('rejects malformed dependencies and cycles before starting work', () => {
    const result = runModuleScenario(
      `
      import { validateTaskGraph } from './scripts/utils/taskGraphRunner.mjs';
      const task = (id, dependsOn = []) => ({
        id, name: id, profile: 'fixture-v1', args: ['success', id], dependsOn
      });
      const cases = [
        [task('a'), task('a')],
        [task('a', ['missing'])],
        [task('a', ['a'])],
        [task('a', ['b']), task('b', ['a'])]
      ];
      const messages = cases.map((tasks) => {
        try { validateTaskGraph(tasks); return 'accepted'; }
        catch (error) { return error.message; }
      });
      process.stdout.write(JSON.stringify(messages));
    `,
      z.array(z.string())
    );

    expect(result).toEqual([
      'Invalid task graph: duplicate task id: a',
      'Invalid task graph: task a depends on unknown task missing',
      'Invalid task graph: task a depends on itself',
      'Invalid task graph: dependency cycle at a'
    ]);
  });

  it('closes admission on first failure, cancels siblings together, and drains them', () => {
    const result = runModuleScenario(
      `
      import { runTaskGraph } from './scripts/utils/taskGraphRunner.mjs';
      const controls = new Map();
      const events = [];
      const startCommand = (task) => {
        let complete;
        const completion = new Promise((resolve) => { complete = resolve; });
        controls.set(task.id, complete);
        events.push('start:' + task.id);
        return {
          child: null,
          completion,
          cancel(reason) { events.push('cancel:' + task.id + ':' + reason); return true; }
        };
      };
      const tasks = [
        { id: 'a', profile: 'fixture-v1', args: ['success', 'a'], dependsOn: [] },
        { id: 'b', profile: 'fixture-v1', args: ['success', 'b'], dependsOn: [] },
        { id: 'late-wave', profile: 'fixture-v1', args: ['success', 'c'], dependsOn: ['a'] }
      ];
      const pending = runTaskGraph(tasks, {
        policyId: 'quality-v1', concurrency: 2, startCommand
      });
      await Promise.resolve();
      controls.get('a')({ ok: false, terminalReason: 'nonzero', exitCode: 7, signal: null });
      await Promise.resolve();
      let resolvedBeforeDrain = false;
      pending.then(() => { resolvedBeforeDrain = true; });
      await Promise.resolve();
      const beforeDrain = resolvedBeforeDrain;
      controls.get('b')({ ok: false, terminalReason: 'cancelled', exitCode: null, signal: 'SIGTERM' });
      const graph = await pending;
      process.stdout.write(JSON.stringify({ events, beforeDrain, graph }));
    `,
      z.object({
        events: z.array(z.string()),
        beforeDrain: z.boolean(),
        graph: z.object({
          ok: z.boolean(),
          cancelled: z.array(z.string()),
          failed: z.array(
            z.object({
              id: z.string(),
              terminalReason: z.string(),
              code: z.number().nullable(),
              signal: z.string().nullable()
            })
          )
        })
      })
    );

    expect(result.beforeDrain).toBe(false);
    expect(result.events).toEqual(['start:a', 'start:b', 'cancel:b:nonzero']);
    expect(result.graph.ok).toBe(false);
    expect(result.graph.cancelled).toEqual(['late-wave', 'b']);
    expect(result.graph.failed[0]).toMatchObject({ id: 'a', code: 7 });
    expect(result.graph.failed).toHaveLength(1);
  });

  it('propagates first failure into real active composite siblings and waits for drain', () => {
    const result = runModuleScenario(
      `
      import { runTaskGraph } from './scripts/utils/taskGraphRunner.mjs';
      import { startBoundedCommand } from './scripts/utils/boundedCommand.mjs';
      import { resolveCommandProfile } from './scripts/config/commandBoundaryProfiles.mjs';
      const environment = { HOME: process.env.HOME, TMPDIR: '/tmp' };
      const guard = resolveCommandProfile('fixture-v1', ['success', 'guard-ok'], { environment });
      const failedLeaf = resolveCommandProfile('fixture-v1', ['exit', '7'], { environment });
      const liveLeaf = resolveCommandProfile('fixture-v1', ['ignore-term', '5000'], { environment });
      const tasks = [
        { id: 'fail', profile: 'vitest-v1', args: ['run'], dependsOn: [] },
        { id: 'sibling', profile: 'vitest-v1', args: ['run'], dependsOn: [] },
        { id: 'late-wave', profile: 'fixture-v1', args: ['success'], dependsOn: ['fail'] }
      ];
      const graph = await runTaskGraph(tasks, {
        policyId: 'quality-v1',
        concurrency: 2,
        startCommand(task) {
          const leaf = task.id === 'fail' ? failedLeaf : liveLeaf;
          return startBoundedCommand(
            { profileId: task.profile, arguments: task.args },
            {
              environment,
              resolveProfile(profileId) {
                return {
                  ...(profileId === 'node-script-standard-v1' ? guard : leaf),
                  profileId
                };
              }
            }
          );
        }
      });
      process.stdout.write(JSON.stringify({
        ok: graph.ok,
        cancelled: graph.cancelled,
        failed: graph.results.fail,
        sibling: graph.results.sibling
      }));
    `,
      z.object({
        ok: z.boolean(),
        cancelled: z.array(z.string()),
        failed: z.object({ terminalReason: z.string(), exitCode: z.number().nullable() }),
        sibling: z.object({
          ok: z.boolean(),
          terminalReason: z.string(),
          cancelled: z.boolean(),
          signal: z.string().nullable(),
          closeObserved: z.boolean(),
          pipeDrainObserved: z.boolean()
        })
      })
    );

    expect(result.ok).toBe(false);
    expect(result.cancelled).toEqual(['late-wave', 'sibling']);
    expect(result.failed).toMatchObject({ terminalReason: 'nonzero', exitCode: 7 });
    expect(result.sibling).toMatchObject({
      ok: false,
      terminalReason: 'nonzero',
      cancelled: true,
      closeObserved: true,
      pipeDrainObserved: true
    });
    expect(['SIGTERM', 'SIGKILL']).toContain(result.sibling.signal);
  });

  it.each(['root-deadline', 'parent-signal'])(
    'routes %s cancellation into a real active composite child',
    (terminalReason) => {
      const result = runModuleScenario(
        `
        import { spawn } from 'node:child_process';
        import { EventEmitter } from 'node:events';
        import { runTaskGraph } from './scripts/utils/taskGraphRunner.mjs';
        import { startBoundedCommand } from './scripts/utils/boundedCommand.mjs';
        import { resolveCommandProfile } from './scripts/config/commandBoundaryProfiles.mjs';
        const environment = { HOME: process.env.HOME, TMPDIR: '/tmp' };
        const guard = resolveCommandProfile('fixture-v1', ['success', 'guard-ok'], { environment });
        const leaf = resolveCommandProfile('fixture-v1', ['ignore-term', '5000'], { environment });
        const signalSource = new EventEmitter();
        let deadline;
        let signalReady;
        const ready = new Promise(resolve => { signalReady = resolve; });
        const pending = runTaskGraph([
          { id: 'active', profile: 'vitest-v1', args: ['run'], dependsOn: [] },
          { id: 'late-wave', profile: 'fixture-v1', args: ['success'], dependsOn: ['active'] }
        ], {
          policyId: 'quality-v1',
          signalSource,
          setTimeoutOperation(callback) { deadline = callback; return 1; },
          clearTimeoutOperation() {},
          startCommand(task) {
            return startBoundedCommand(
              { profileId: task.profile, arguments: task.args },
              {
                environment,
                spawnOperation(executable, args, options) {
                  const child = spawn(executable, args, options);
                  let output = '';
                  child.stdout?.on('data', chunk => {
                    output += chunk.toString();
                    if (output.includes('term-handler-ready\\n')) signalReady();
                  });
                  return child;
                },
                resolveProfile(profileId) {
                  return {
                    ...(profileId === 'node-script-standard-v1' ? guard : leaf),
                    profileId
                  };
                }
              }
            );
          }
        });
        // The runtime guard can take longer than 50 ms on a loaded runner.
        // Only the real leaf installs this handler and emits the ready marker.
        await Promise.race([
          ready,
          pending.then(() => { throw new Error('Leaf exited before becoming ready'); })
        ]);
        if (${JSON.stringify(terminalReason)} === 'root-deadline') deadline();
        else signalSource.emit('SIGTERM');
        const graph = await pending;
        process.stdout.write(JSON.stringify({
          ok: graph.ok,
          cancelled: graph.cancelled,
          active: graph.results.active
        }));
      `,
        z.object({
          ok: z.boolean(),
          cancelled: z.array(z.string()),
          active: z.object({
            ok: z.boolean(),
            terminalReason: z.string(),
            cancelled: z.boolean(),
            signal: z.string().nullable(),
            closeObserved: z.boolean(),
            pipeDrainObserved: z.boolean()
          })
        })
      );

      expect(result.ok).toBe(false);
      expect(result.cancelled).toEqual(['late-wave', 'active']);
      expect(result.active).toMatchObject({
        ok: false,
        terminalReason,
        cancelled: true,
        closeObserved: true,
        pipeDrainObserved: true
      });
      expect(['SIGTERM', 'SIGKILL']).toContain(result.active.signal);
    }
  );

  it.each(['quality', 'preflight'])('reports actionable %s root failure output', (owner) => {
    const report = runModuleScenario(
      `
      import { runQualityChecks } from './scripts/quality-check.mjs';
      import { runPreflight } from './scripts/verify-preflight.mjs';
      const messages = [];
      console.error = (message) => messages.push(String(message));
      const run = ${JSON.stringify(owner)} === 'quality' ? runQualityChecks : runPreflight;
      const result = await run({ startCommand() { return {
        cancel() { return true; },
        completion: Promise.resolve({
          ok: false, terminalReason: 'nonzero', exitCode: 7, signal: null,
          output: { stdout: { text: 'runtime mismatch: expected Node 24' },
            stderr: { text: 'x'.repeat(20000) + '\\nREPAIR: install pinned runtime' } }
        })
      }; } });
      process.stdout.write(JSON.stringify({ messages, code: result.failed[0]?.code }));
      `,
      z.object({ messages: z.array(z.string()), code: z.number() })
    );
    const text = report.messages.join('\n');
    expect(report.code).toBe(7);
    expect(text).toContain('verify-runtime');
    expect(text).toContain('npm-script-quick-v1');
    expect(text).toContain('verify:runtime');
    expect(text).toContain('nonzero');
    expect(text).toContain('exit=7');
    expect(text).toContain('runtime mismatch: expected Node 24');
    expect(text).toContain('REPAIR: install pinned runtime');
    expect(text).toContain('truncated');
    expect(text).toContain('Cancelled');
    expect(Buffer.byteLength(text)).toBeLessThan(18000);
  });

  it.each(['spawn-error', 'late-rejection', 'timeout'])(
    'reports %s even without captured output',
    (reason) => {
      const report = runModuleScenario(
        `
        import { runTaskGraph, formatTaskGraphFailure } from './scripts/utils/taskGraphRunner.mjs';
        const reason = ${JSON.stringify(reason)};
        const tasks = [{ id: 'broken', profile: 'fixture-v1', args: ['success'], dependsOn: [] }];
        const result = await runTaskGraph(tasks, { policyId: 'quality-v1', startCommand() {
          if (reason === 'spawn-error') throw new Error('spawn detail');
          return { cancel() { return true; }, completion: reason === 'late-rejection'
            ? Promise.reject(new Error('rejection detail'))
            : Promise.resolve({ ok: false, terminalReason: 'timeout', exitCode: null, signal: 'SIGKILL' }) };
        }});
        process.stdout.write(JSON.stringify(formatTaskGraphFailure(result, tasks)));
        `,
        z.string()
      );
      expect(report).toContain('Root failure: broken [broken]');
      expect(report).toContain(`reason=${reason}`);
      expect(report).toContain('profile=fixture-v1');
      if (reason === 'timeout') expect(report).toContain('signal=SIGKILL');
      else expect(report).toContain(reason === 'spawn-error' ? 'spawn detail' : 'rejection detail');
    }
  );

  it('maps a failed graph with child exit zero to a nonzero CLI result and explains cleanup', () => {
    const result = runModuleScenario(
      `
      import { runTaskGraph, formatTaskGraphFailure, taskGraphExitCode } from './scripts/utils/taskGraphRunner.mjs';
      const tasks = [{ id: 'late-overflow', profile: 'fixture-v1', args: ['success'] }];
      const graph = await runTaskGraph(tasks, {
        policyId: 'quality-v1',
        startCommand() {
          return { child: null, cancel: () => false, completion: Promise.resolve({
            ok: false, terminalReason: 'output-overflow', exitCode: 0, closeObserved: false,
            pipeDrainObserved: false, cleanupTimedOut: true,
            escalation: [{ signal: 'SIGTERM', delivered: false, errorCode: 'EPERM' }]
          }) };
        }
      });
      process.stdout.write(JSON.stringify({
        code: taskGraphExitCode(graph),
        report: formatTaskGraphFailure(graph, tasks)
      }));
      `,
      z.object({ code: z.number(), report: z.string() })
    );
    expect(result.code).toBe(1);
    expect(result.report).toContain('reason=output-overflow exit=0');
    expect(result.report).toContain('SIGTERM could not be delivered (EPERM)');
    expect(result.report).toContain('cleanup deadline expired (close=false, pipeDrain=false)');
  });

  it('uses fixed bounded concurrency and admits the next wave only after success', () => {
    const result = runModuleScenario(
      `
      import { runTaskGraph } from './scripts/utils/taskGraphRunner.mjs';
      const controls = new Map();
      const started = [];
      const startCommand = (task) => {
        let complete;
        const completion = new Promise((resolve) => { complete = resolve; });
        controls.set(task.id, complete);
        started.push(task.id);
        return { child: null, completion, cancel() { return true; } };
      };
      const tasks = ['a', 'b', 'c'].map((id) => ({
        id, profile: 'fixture-v1', args: ['success', id], dependsOn: []
      }));
      const pending = runTaskGraph(tasks, {
        policyId: 'quality-v1', concurrency: 2, startCommand
      });
      await Promise.resolve();
      const firstWave = [...started];
      controls.get('a')({ ok: true, terminalReason: 'success', exitCode: 0, signal: null });
      await Promise.resolve();
      await Promise.resolve();
      const secondWave = [...started];
      controls.get('b')({ ok: true, terminalReason: 'success', exitCode: 0, signal: null });
      controls.get('c')({ ok: true, terminalReason: 'success', exitCode: 0, signal: null });
      const graph = await pending;
      process.stdout.write(JSON.stringify({ firstWave, secondWave, graph }));
    `,
      z.object({
        firstWave: z.array(z.string()),
        secondWave: z.array(z.string()),
        graph: z.object({
          ok: z.boolean(),
          completed: z.array(z.string())
        })
      })
    );

    expect(result.firstWave).toEqual(['a', 'b']);
    expect(result.secondWave).toEqual(['a', 'b', 'c']);
    expect(result.graph.ok).toBe(true);
    expect(result.graph.completed).toEqual(['a', 'b', 'c']);
  });

  it('uses the aggregate deadline to cancel and drain running work', () => {
    const result = runModuleScenario(
      `
      import { runTaskGraph } from './scripts/utils/taskGraphRunner.mjs';
      let deadline;
      let complete;
      const events = [];
      const handle = {
        child: null,
        completion: new Promise((resolve) => { complete = resolve; }),
        cancel(reason) { events.push('cancel:' + reason); return true; }
      };
      const pending = runTaskGraph([
        { id: 'a', profile: 'fixture-v1', args: ['success', 'a'], dependsOn: [] },
        { id: 'b', profile: 'fixture-v1', args: ['success', 'b'], dependsOn: ['a'] }
      ], {
        policyId: 'quality-v1',
        startCommand() { return handle; },
        setTimeoutOperation(callback) { deadline = callback; return 1; },
        clearTimeoutOperation() {}
      });
      deadline();
      complete({ ok: false, terminalReason: 'root-deadline', exitCode: null, signal: null });
      const graph = await pending;
      process.stdout.write(JSON.stringify({ events, graph }));
    `,
      z.object({
        events: z.array(z.string()),
        graph: z.object({
          ok: z.boolean(),
          cancelled: z.array(z.string())
        })
      })
    );

    expect(result.events).toEqual(['cancel:root-deadline']);
    expect(result.graph.ok).toBe(false);
    expect(result.graph.cancelled).toEqual(['b', 'a']);
  });
});
