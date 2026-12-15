import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { parseManagedCommandInvocationArgv } from './config/commandBoundaryProfiles.mjs';
import {
  formatTaskGraphFailure,
  runTaskGraph,
  taskGraphExitCode
} from './utils/taskGraphRunner.mjs';
import {
  createE2eTestShards,
  createUnitTestShards,
  expandShardPatterns,
  scheduleUnitTestShards
} from './utils/testShards.mjs';

export function createTestShardTaskGraph(suite, shardId) {
  const shards = suite === 'unit' ? createUnitTestShards() : createE2eTestShards();
  const selected = shardId ? shards.filter((shard) => shard.id === shardId) : shards;
  if (selected.length === 0) throw new Error(`Unknown ${suite} shard: ${String(shardId)}`);
  const config = suite === 'unit' ? 'vitest.unit.config.ts' : 'vitest.e2e.config.ts';
  const tasks = [
    {
      id: 'verify-runtime',
      name: 'Runtime engine guard',
      profile: 'node-script-standard-v1',
      args: ['scripts/verify-runtime.mjs'],
      dependsOn: []
    }
  ];
  const groups = selected.map(({ id, patterns }) => {
    const files = expandShardPatterns(patterns);
    if (files.length === 0) throw new Error(`${suite} shard ${id} did not match any test files`);
    return { id, files };
  });
  const batches = suite === 'unit' && !shardId ? scheduleUnitTestShards(groups) : groups;
  // Concurrent leaves must not overwrite the same Vitest results.json.
  const flags = batches.length > 1 ? ['--no-cache'] : [];
  // Parallel unit runs on macOS hit a Node 24 WorkerThread SIGSEGV during V8 marking.
  if (suite === 'unit' && batches.length > 1 && process.platform === 'darwin') {
    flags.push('--pool=forks');
  }
  for (const { id, files } of batches) {
    tasks.push({
      id: `shard:${id}`,
      name: `${suite} shard ${id}`,
      profile: 'vitest-v1',
      args: ['run', '--config', config, ...flags, ...files],
      dependsOn: ['verify-runtime']
    });
  }
  return { policyId: 'vitest-shards-v1', tasks };
}

export async function main(argv = process.argv.slice(2), options = {}) {
  const parsed = parseManagedCommandInvocationArgv([
    'node',
    'scripts/run-test-shards.mjs',
    ...argv
  ]);
  const [suite, shardId] = parsed.arguments;
  const graph = createTestShardTaskGraph(suite, shardId);
  const result = await runTaskGraph(graph.tasks, {
    policyId: graph.policyId,
    ...options,
    concurrency: shardId ? 1 : options.concurrency
  });
  if (!result.ok) console.error(formatTaskGraphFailure(result, graph.tasks));
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await main();
    process.exitCode = taskGraphExitCode(result);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
