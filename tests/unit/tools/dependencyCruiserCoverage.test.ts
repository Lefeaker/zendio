import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { MAX_INPUT_JSON_BYTES } from '../../../tools/report-dependency-cruiser-coverage.mjs';

const scriptPath = resolve('tools/report-dependency-cruiser-coverage.mjs');

function writeCruiseResult(payload: unknown): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'aiiinob-depcruise-'));
  const path = join(dir, 'result.json');
  writeFileSync(path, JSON.stringify(payload), 'utf8');
  return { dir, path };
}

function makeCruiseResult(args: {
  modules: number;
  dependencies: number;
  violations?: Array<Record<string, unknown>>;
}) {
  return {
    modules: Array.from({ length: args.modules }, (_, index) => ({
      source: `src/module-${index}.ts`,
      dependencies:
        index < args.dependencies
          ? [{ module: `./module-${index + 1}`, couldNotResolve: false }]
          : []
    })),
    summary: {
      totalCruised: args.modules,
      totalDependenciesCruised: args.dependencies,
      violations: args.violations ?? []
    }
  };
}

describe('dependency-cruiser coverage report', () => {
  it('accepts a full graph with no violations', () => {
    const fixture = writeCruiseResult(makeCruiseResult({ modules: 400, dependencies: 300 }));
    try {
      const output = execFileSync(process.execPath, [scriptPath, '--input-json', fixture.path], {
        encoding: 'utf8'
      });
      expect(output).toContain('modules=400 dependencies=300 violations=0');
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it('rejects an unresolved alias even when the JSON contains no rule violations', () => {
    const graph = makeCruiseResult({ modules: 400, dependencies: 300 });
    graph.modules[0] = {
      source: 'src/module-0.ts',
      dependencies: [{ module: '@shared/missing', couldNotResolve: true }]
    };
    const fixture = writeCruiseResult(graph);
    try {
      const result = spawnSync(process.execPath, [scriptPath, '--input-json', fixture.path], {
        encoding: 'utf8'
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('violations=0 unresolved=1');
      expect(result.stderr).toContain('src/module-0.ts -> @shared/missing');
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['missing modules', 'DEPENDENCY_CRUISER_GRAPH_INVALID'],
    ['missing violations', 'DEPENDENCY_CRUISER_GRAPH_INVALID'],
    ['inflated edge count', 'DEPENDENCY_CRUISER_SUMMARY_MISMATCH'],
    ['damaged JSON', 'DEPENDENCY_CRUISER_JSON_INVALID'],
    ['over limit', 'DEPENDENCY_CRUISER_INPUT_INVALID']
  ])('rejects %s', (fault, error) => {
    const graph = makeCruiseResult({ modules: 400, dependencies: 300 });
    const fixture = writeCruiseResult(graph);
    try {
      if (fault === 'missing modules')
        writeFileSync(fixture.path, JSON.stringify({ summary: graph.summary }));
      if (fault === 'missing violations') {
        const summary = { ...graph.summary, violations: undefined };
        writeFileSync(fixture.path, JSON.stringify({ ...graph, summary }));
      }
      if (fault === 'inflated edge count') {
        graph.modules[0] = { source: 'src/module-0.ts', dependencies: [] };
        writeFileSync(fixture.path, JSON.stringify(graph));
      }
      if (fault === 'damaged JSON') writeFileSync(fixture.path, '{');
      if (fault === 'over limit') truncateSync(fixture.path, MAX_INPUT_JSON_BYTES + 1);
      const result = spawnSync(process.execPath, [scriptPath, '--input-json', fixture.path], {
        encoding: 'utf8'
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it('fails when coverage is too small', () => {
    const fixture = writeCruiseResult(makeCruiseResult({ modules: 2, dependencies: 1 }));
    try {
      const result = spawnSync(process.execPath, [scriptPath, '--input-json', fixture.path], {
        encoding: 'utf8'
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('modules=2 dependencies=1 violations=0');
      expect(result.stderr).toContain('module coverage below threshold');
      expect(result.stderr).toContain('dependency coverage below threshold');
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it('fails when dependency-cruiser reports violations', () => {
    const fixture = writeCruiseResult(
      makeCruiseResult({
        modules: 400,
        dependencies: 300,
        violations: [
          {
            from: 'src/a.ts',
            to: 'src/b.ts',
            rule: { name: 'no-circular' }
          }
        ]
      })
    );
    try {
      const result = spawnSync(process.execPath, [scriptPath, '--input-json', fixture.path], {
        encoding: 'utf8'
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('modules=400 dependencies=300 violations=1');
      expect(result.stderr).toContain('no-circular: src/a.ts -> src/b.ts');
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});
