import { globSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createTestShardTaskGraph, main } from '../../../scripts/run-test-shards.mjs';
import type { TestShardTask } from '../../../scripts/run-test-shards.mjs';
import {
  resolveCommandProfile,
  validateProfileArguments
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import { startBoundedCommand } from '../../../scripts/utils/boundedCommand.mjs';
import type { BoundedCommandResult } from '../../../scripts/utils/boundedCommand.mjs';

function graphFor(platform: NodeJS.Platform, suite: 'unit' | 'e2e') {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!descriptor) throw new Error('Missing platform descriptor');
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
  try {
    return createTestShardTaskGraph(suite);
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
}

describe('Vitest shard command graph', () => {
  it.each<NodeJS.Platform>(['darwin', 'linux'])('locks Vitest shards on %s', (platform) => {
    const verifySuite = (suite: 'unit' | 'e2e', shardIds: string[], config: string) => {
      const graph = graphFor(platform, suite);
      const prefix = ['run', '--config', config, '--no-cache'];
      if (suite === 'unit' && platform === 'darwin') prefix.push('--pool=forks');

      expect(graph.policyId).toBe('vitest-shards-v1');
      expect(graph.tasks[0]).toEqual({
        id: 'verify-runtime',
        name: 'Runtime engine guard',
        profile: 'node-script-standard-v1',
        args: ['scripts/verify-runtime.mjs'],
        dependsOn: []
      });
      expect(graph.tasks.slice(1).map((task) => task.id)).toEqual(
        shardIds.map((shardId) => `shard:${shardId}`)
      );
      for (const [index, shardId] of shardIds.entries()) {
        const task = graph.tasks[index + 1];
        if (!task) throw new Error(`Missing ${suite} shard task: ${shardId}`);
        expect(task).toMatchObject({
          id: `shard:${shardId}`,
          name: `${suite} shard ${shardId}`,
          profile: 'vitest-v1',
          dependsOn: ['verify-runtime']
        });
        expect(task.args.slice(0, prefix.length)).toEqual(prefix);
        expect(validateProfileArguments(task.profile, task.args)).toEqual(task.args);
        const files = task.args.slice(prefix.length);
        expect(files.length, `${suite}:${shardId}`).toBeGreaterThan(0);
        expect(files).toEqual([...files].sort());
        for (const file of files) expect(file).toMatch(/^tests\//u);
      }
    };

    verifySuite(
      'unit',
      ['tools-scripts', 'shared', 'options', 'content-1', 'content-2', 'tools-other', 'background'],
      'vitest.unit.config.ts'
    );
    verifySuite('e2e', ['ai-chat', 'content', 'options', 'video'], 'vitest.e2e.config.ts');
  });

  it('rejects cross-suite and unknown shard identifiers before command start', () => {
    expect(() => createTestShardTaskGraph('unit', 'content-1')).toThrow(
      'Unknown unit shard: content-1'
    );
    expect(() => createTestShardTaskGraph('unit', 'video')).toThrow('Unknown unit shard: video');
    expect(() => createTestShardTaskGraph('e2e', 'tools')).toThrow('Unknown e2e shard: tools');
  });

  it('partitions each named unit group exactly once across scheduled batches', () => {
    const batches = createTestShardTaskGraph('unit').tasks.slice(1);
    const filesOf = (task: TestShardTask) => task.args.filter((arg) => arg.startsWith('tests/'));
    const scheduledFiles = batches.flatMap(filesOf);
    expect(scheduledFiles.sort()).toEqual(
      globSync('tests/unit/**/*.test.ts')
        .map((file) => file.replaceAll('\\', '/'))
        .sort()
    );
    for (const id of ['background', 'content', 'options', 'shared', 'tools']) {
      const selected = createTestShardTaskGraph('unit', id).tasks.slice(1);
      expect(selected).toHaveLength(1);
      expect(selected[0]).toMatchObject({ id: `shard:${id}`, profile: 'vitest-v1' });
      expect(selected[0]?.args.slice(0, 3)).toEqual(['run', '--config', 'vitest.unit.config.ts']);
      const expected = selected[0]?.args.slice(3);
      const scheduled = batches
        .filter((task) => task.id === `shard:${id}` || task.id.startsWith(`shard:${id}-`))
        .flatMap(filesOf);
      expect(scheduled.sort()).toEqual(expected);
    }
  });

  it('cancels real active Vitest composites on first shard failure without a late wave', async () => {
    const environment = { HOME: process.env.HOME, TMPDIR: '/tmp' };
    const guardSpec = resolveCommandProfile('fixture-v1', ['success', 'guard-ok'], {
      environment
    });
    const failedSpec = resolveCommandProfile('fixture-v1', ['exit', '7'], { environment });
    const liveSpec = resolveCommandProfile('fixture-v1', ['ignore-term', '5000'], {
      environment
    });
    const started: string[] = [];
    const observed = new Map<string, BoundedCommandResult>();
    const startCommand = (task: TestShardTask) => {
      started.push(task.id);
      const leafSpec = task.id === 'shard:tools-scripts' ? failedSpec : liveSpec;
      const handle = startBoundedCommand(
        { profileId: task.profile, arguments: task.args },
        {
          environment,
          resolveProfile(profileId) {
            if (task.id === 'verify-runtime') return { ...guardSpec, profileId };
            return {
              ...(profileId === 'node-script-standard-v1' ? guardSpec : leafSpec),
              profileId
            };
          }
        }
      );
      void handle.completion.then((result) => observed.set(task.id, result));
      return handle;
    };

    const result = await main(['unit'], { concurrency: 3, startCommand });

    expect(result.ok).toBe(false);
    expect(started).toEqual([
      'verify-runtime',
      'shard:tools-scripts',
      'shard:shared',
      'shard:options'
    ]);
    expect(observed.get('shard:tools-scripts')).toMatchObject({
      terminalReason: 'nonzero',
      exitCode: 7
    });
    for (const id of ['shard:shared', 'shard:options']) {
      expect(observed.get(id)).toMatchObject({
        ok: false,
        terminalReason: 'nonzero',
        cancelled: true,
        closeObserved: true,
        pipeDrainObserved: true
      });
    }
    expect(result.failed).toEqual([
      expect.objectContaining({ id: 'shard:tools-scripts', code: 7 })
    ]);
  });
});
