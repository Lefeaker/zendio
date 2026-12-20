import { lstatSync, openSync, closeSync, readFileSync } from 'node:fs';
import { constants as fsConstants } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LOCKED_DEPENDENCY_CRUISER,
  runLockedDependencyCruiser
} from '../scripts/utils/releasePublicBuildConfig.mjs';

export const MIN_MODULES = 400;
export const MIN_DEPENDENCIES = 300;
export const MAX_INPUT_JSON_BYTES = LOCKED_DEPENDENCY_CRUISER.stdoutBytes;

function readBoundedFixture(path) {
  const stats = lstatSync(path);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_INPUT_JSON_BYTES) {
    throw new Error('DEPENDENCY_CRUISER_INPUT_INVALID');
  }
  const fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const bytes = readFileSync(fd);
    if (bytes.length !== stats.size) throw new Error('DEPENDENCY_CRUISER_INPUT_CHANGED');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function parseCruiseJson(bytes) {
  const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (input.length === 0 || input.length > MAX_INPUT_JSON_BYTES) {
    throw new Error('DEPENDENCY_CRUISER_JSON_SIZE_INVALID');
  }
  let value;
  try {
    value = JSON.parse(input.toString('utf8'));
  } catch (error) {
    throw new Error(
      `DEPENDENCY_CRUISER_JSON_INVALID:${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('DEPENDENCY_CRUISER_JSON_SHAPE_INVALID');
  }
  return value;
}

export function summarizeCruise(cruiseResult) {
  const { modules, summary } = cruiseResult;
  if (!Array.isArray(modules) || !Array.isArray(summary?.violations)) {
    throw new Error('DEPENDENCY_CRUISER_GRAPH_INVALID');
  }
  let dependencies = 0;
  const unresolved = [];
  for (const item of modules) {
    if (typeof item?.source !== 'string' || !Array.isArray(item.dependencies)) {
      throw new Error('DEPENDENCY_CRUISER_MODULE_INVALID');
    }
    for (const edge of item.dependencies) {
      if (typeof edge?.module !== 'string' || typeof edge.couldNotResolve !== 'boolean') {
        throw new Error('DEPENDENCY_CRUISER_EDGE_INVALID');
      }
      dependencies += 1;
      if (edge.couldNotResolve) unresolved.push({ from: item.source, to: edge.module });
    }
  }
  if (
    modules.length !== summary.totalCruised ||
    dependencies !== summary.totalDependenciesCruised ||
    (summary.error ?? 0) + (summary.warn ?? 0) + (summary.info ?? 0) > summary.violations.length
  ) {
    throw new Error('DEPENDENCY_CRUISER_SUMMARY_MISMATCH');
  }
  return { modules: modules.length, dependencies, unresolved, violations: summary.violations };
}

export function evaluateCruise(summary) {
  const failures = [];
  if (summary.modules < MIN_MODULES) {
    failures.push(
      `module coverage below threshold: modules=${summary.modules} minimum=${MIN_MODULES}; stop for owner review if the full graph is genuinely smaller`
    );
  }
  if (summary.dependencies < MIN_DEPENDENCIES) {
    failures.push(
      `dependency coverage below threshold: dependencies=${summary.dependencies} minimum=${MIN_DEPENDENCIES}; stop for owner review if the full graph is genuinely smaller`
    );
  }
  if (summary.unresolved.length > 0) {
    const examples = summary.unresolved.slice(0, 20).map(({ from, to }) => `${from} -> ${to}`);
    failures.push(`unresolved dependencies (first 20):\n${examples.join('\n')}`);
  }
  if (summary.violations.length > 0) {
    const violationList = summary.violations
      .map((violation) => {
        const rule = violation.rule?.name ?? 'unknown-rule';
        return `${rule}: ${violation.from ?? 'unknown'} -> ${violation.to ?? 'unknown'}`;
      })
      .join('\n');
    failures.push(`dependency-cruiser violations found:\n${violationList}`);
  }
  return failures;
}

function parseArgs(args) {
  if (args.length === 0) return { inputJson: null };
  if (args.length !== 2 || args[0] !== '--input-json' || !args[1] || args[1].startsWith('--')) {
    throw new Error('DEPENDENCY_CRUISER_ARGUMENTS_INVALID');
  }
  return { inputJson: resolve(args[1]) };
}

export function runDependencyCruiserReport(args = [], dependencies = {}) {
  const { inputJson } = parseArgs(args);
  const bytes = inputJson
    ? readBoundedFixture(inputJson)
    : (dependencies.runLockedDependencyCruiser ?? runLockedDependencyCruiser)().stdout;
  const cruiseResult = parseCruiseJson(bytes);
  const summary = summarizeCruise(cruiseResult);
  return Object.freeze({ summary, failures: evaluateCruise(summary) });
}

function main() {
  const report = runDependencyCruiserReport(process.argv.slice(2));
  console.log(
    `modules=${report.summary.modules} dependencies=${report.summary.dependencies} violations=${report.summary.violations.length} unresolved=${report.summary.unresolved.length}`
  );
  if (report.failures.length > 0) {
    console.error(report.failures.join('\n'));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
