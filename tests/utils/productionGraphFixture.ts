import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll } from 'vitest';

// A suite owns one immutable production graph. Parallel readers never share
// the CLI report path with another suite or a developer's local audit.
export function useProductionGraph(root: string): () => string {
  let directory: string | undefined;
  const graphPath = () => {
    if (!directory) throw new Error('Production graph fixture is unavailable');
    return join(directory, 'production-build-graph.json');
  };
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'zendio-audit-'));
    await promisify(execFile)(
      process.execPath,
      ['tools/report-production-build-graph.mjs', '--write-json', graphPath()],
      { cwd: root }
    );
  });
  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  return graphPath;
}
