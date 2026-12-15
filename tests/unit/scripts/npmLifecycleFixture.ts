import { chmodSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import packageJson from '../../../package.json';
import { cleanEnvironment, temporaryRoot, installAttemptConfigs } from './commandBoundaryFixtures';

function githubActionsLifecycleAttempt(): {
  attemptRoot: string;
  environment: Record<string, string>;
} {
  const runnerTemp = realpathSync(temporaryRoot());
  const runId = '123456';
  const runAttempt = '1';
  const job = 'lifecycle-contract';
  const attemptRoot = join(runnerTemp, `zendio-ci-node-${runId}-${runAttempt}-${job}`);
  mkdirSync(attemptRoot, { mode: 0o700 });
  chmodSync(attemptRoot, 0o700);
  return {
    attemptRoot,
    environment: {
      CI: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_JOB: job,
      GITHUB_RUN_ATTEMPT: runAttempt,
      GITHUB_RUN_ID: runId,
      RUNNER_TEMP: runnerTemp,
      ZENDIO_JOB_CLASS: 'generic-v1'
    }
  };
}

export function verifiedNpmLifecycleEnvironment({
  event = 'lint:css',
  githubActions = false,
  includeLowercaseUserconfig = true,
  extra = {}
}: {
  event?: keyof typeof packageJson.scripts;
  githubActions?: boolean;
  includeLowercaseUserconfig?: boolean;
  extra?: Record<string, string>;
} = {}): NodeJS.ProcessEnv {
  const githubAttempt = githubActions ? githubActionsLifecycleAttempt() : null;
  const root = githubAttempt?.attemptRoot ?? realpathSync(temporaryRoot());
  installAttemptConfigs(root);
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  chmodSync(home, 0o700);
  // Match the installed paths for both the rule matrix and real admission cases.
  const nodePath = realpathSync(process.execPath);
  const cliPath = realpathSync(join(dirname(nodePath), 'npm'));
  const runtimePrefix = resolve(dirname(nodePath), '..');
  const npmRoot = resolve(dirname(cliPath), '..');
  const userconfig = join(root, 'install/npm-userconfig');
  const globalconfig = join(root, 'install/npm-globalconfig');
  return cleanEnvironment({
    ...(githubAttempt?.environment ?? {}),
    HOME: home,
    INIT_CWD: resolve('.'),
    NODE: nodePath,
    NPM_CONFIG_GLOBALCONFIG: globalconfig,
    NPM_CONFIG_USERCONFIG: userconfig,
    PWD: resolve('.'),
    npm_command: 'run-script',
    npm_config_allow_scripts: '',
    npm_config_cache: join(home, '.npm'),
    npm_config_global_prefix: runtimePrefix,
    npm_config_globalconfig: globalconfig,
    npm_config_init_module: join(home, '.npm-init.js'),
    npm_config_local_prefix: resolve('.'),
    npm_config_node_gyp: join(npmRoot, 'node_modules/node-gyp/bin/node-gyp.js'),
    npm_config_noproxy: '',
    npm_config_npm_version: '11.19.0',
    npm_config_prefix: runtimePrefix,
    npm_config_user_agent: `npm/11.19.0 node/${process.version} ${process.platform} ${process.arch} workspaces/false${githubActions ? ' ci/github-actions' : ''}`,
    ...(includeLowercaseUserconfig ? { npm_config_userconfig: userconfig } : {}),
    npm_execpath: cliPath,
    npm_lifecycle_event: event,
    npm_lifecycle_script: packageJson.scripts[event],
    npm_node_execpath: nodePath,
    npm_package_json: resolve('package.json'),
    npm_package_name: packageJson.name,
    npm_package_version: packageJson.version,
    ...extra
  });
}
