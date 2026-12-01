import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseManagedCommandInvocationArgv } from './config/commandBoundaryProfiles.mjs';
import { startBoundedCommand } from './utils/boundedCommand.mjs';
import {
  formatTaskGraphFailure,
  runTaskGraph,
  taskGraphExitCode
} from './utils/taskGraphRunner.mjs';
import { acquirePlaywrightBuildLease } from './utils/playwrightBuildLease.mjs';
import { createBrowserTestShardSuites } from './utils/testShards.mjs';

export function createBrowserShardTaskGraph(suite) {
  const suites = createBrowserTestShardSuites();
  const shards = Object.hasOwn(suites, suite) ? suites[suite] : undefined;
  if (!shards) throw new Error(`Unknown browser shard suite: ${String(suite)}`);
  const buildId = suite === 'bundled' ? 'build:bundled-dist' : 'build:browser-shard-dist';
  return {
    policyId: 'browser-shards-v1',
    tasks: [
      {
        id: 'verify-runtime',
        name: 'Runtime engine guard',
        profile: 'node-script-standard-v1',
        args: ['scripts/verify-runtime.mjs'],
        dependsOn: []
      },
      {
        id: buildId,
        name: suite === 'bundled' ? 'fresh bundled Chromium dist' : 'fresh browser shard dist',
        profile: 'npm-script-build-v1',
        args: ['build:dev'],
        dependsOn: ['verify-runtime']
      },
      ...shards.map((shard) => ({
        id: `shard:${shard.id}`,
        name: `browser shard ${shard.id}`,
        profile: 'playwright-v1',
        args: [...shard.args],
        dependsOn: shard.dependsOn?.map((dependency) => `shard:${dependency}`) ?? [buildId]
      }))
    ]
  };
}

export function createBrowserShardEnvironment(taskId, environment = process.env, options = {}) {
  if (taskId.startsWith('build:')) {
    return { ...environment, BUILD_DIST_DIR: resolveShardDistDir(taskId === 'build:bundled-dist') };
  }
  if (!taskId.startsWith('shard:')) return { ...environment };
  const shardId = sanitizeShardId(taskId.slice('shard:'.length));
  const port = resolveBundledShardPort(shardId);
  const {
    PLAYWRIGHT_SKIP_WEB_SERVER_BUILD: _skipBuild,
    PLAYWRIGHT_WEB_SERVER_PORT: _port,
    ...base
  } = environment;
  return {
    ...base,
    ...(options.coordinatorOwnsBuild ? { PLAYWRIGHT_SKIP_WEB_SERVER_BUILD: '1' } : {}),
    PLAYWRIGHT_DIST_DIR: resolveShardDistDir(port !== undefined),
    ...(port ? { PLAYWRIGHT_WEB_SERVER_PORT: port } : {}),
    PLAYWRIGHT_OUTPUT_DIR: path.join('test-results/browser-shards', shardId),
    PLAYWRIGHT_HTML_REPORT_DIR: path.join('build/reports/playwright-shards', shardId)
  };
}

export async function main(argv = process.argv.slice(2), options = {}) {
  const directArguments = argv[0] === 'node' ? argv.slice(2) : argv;
  const parsed = parseManagedCommandInvocationArgv([
    'node',
    'scripts/run-browser-test-shards.mjs',
    ...directArguments
  ]);
  const [suite] = parsed.arguments;
  const graph = createBrowserShardTaskGraph(suite);
  const startOperation = options.startCommandOperation ?? startBoundedCommand;
  const startCommand =
    options.startCommand ??
    ((task) =>
      startOperation(
        { profileId: task.profile, arguments: task.args },
        {
          environment: createBrowserShardEnvironment(task.id, options.environment, {
            coordinatorOwnsBuild: true
          })
        }
      ));
  const acquireBuildLeaseOperation =
    options.acquireBuildLeaseOperation ?? acquirePlaywrightBuildLease;
  const releaseBuildLease = await acquireBuildLeaseOperation({ rootDir: process.cwd() });
  let retainLease = false;
  try {
    const result = await runTaskGraph(graph.tasks, {
      policyId: graph.policyId,
      startCommand,
      ...(options.taskGraphOptions ?? {})
    });
    retainLease = Object.values(result.results).some((command) => command.cleanupTimedOut);
    if (!result.ok) console.error(formatTaskGraphFailure(result, graph.tasks));
    if (retainLease) {
      console.error('[browser-shards] Build lease retained pending child process cleanup.');
    }
    return result;
  } finally {
    if (!retainLease) await releaseBuildLease();
  }
}

function sanitizeShardId(value) {
  return value.replace(/[^a-zA-Z0-9._-]+/gu, '-');
}

function resolveShardDistDir(bundled) {
  return bundled ? 'build/dist-u02c2-bundled-chromium' : 'build/dist-browser-shards';
}

function resolveBundledShardPort(shardId) {
  if (shardId === 'bundled-e2e') return '43103';
  if (shardId === 'bundled-visual') return '43104';
  return undefined;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await main();
    process.exitCode = taskGraphExitCode(result);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
