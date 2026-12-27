import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildGraphFixture, productionOutputs, scriptPath } from './fixtures/productionBuildGraph';

interface ProductionBuildGraphFixtureReport {
  configuredEntrypoints: Record<string, string>;
  reachableSources: Record<string, { entrypointOwners: string[] }>;
  requiredEntrypoints: { missing: string[] };
}

describe('report-production-build-graph', () => {
  it('uses production build defines when creating the audit graph', async () => {
    const module = (await import(pathToFileURL(scriptPath).href)) as {
      createProductionBuildGraphDefine: () => Record<string, string>;
    };

    const define = module.createProductionBuildGraphDefine();

    expect(define['process.env.NODE_ENV']).toBe(JSON.stringify('production'));
    expect(define.__DEV__).toBe('false');
  });

  it('reports structured entrypoint ownership from an esbuild metafile', () => {
    const fixture = buildGraphFixture({
      ...productionOutputs,
      'build/audit/options/index.js': {
        ...productionOutputs['build/audit/options/index.js'],
        imports: [{ path: 'build/audit/chunk-options.js', kind: 'import-statement' }]
      },
      'build/audit/chunk-options.js': {
        inputs: { 'src/options/app/bootstrap.ts': { bytesInOutput: 10 } }
      }
    });
    const { status, stdout: output, stderr } = fixture.run('--write-json', 'graph.json');
    expect(status, stderr).toBe(0);
    expect(existsSync(fixture.defaultReport)).toBe(false);
    expect(output).toContain('Production Build Graph Report');
    expect(output).toContain('src/options/index.ts');
    expect(output).toContain('src/content/index.ts');

    const json = JSON.parse(
      readFileSync(join(fixture.cwd, 'graph.json'), 'utf8')
    ) as ProductionBuildGraphFixtureReport;
    expect(
      json.reachableSources['src/content/video/platforms/bilibiliPlayerBridge.ts'].entrypointOwners
    ).toEqual(
      expect.arrayContaining([
        'src/content/video/platforms/bilibiliPlayerMain.ts',
        'src/content/video/platforms/bilibiliPlayerFrame.ts'
      ])
    );
    expect(json.reachableSources['src/options/index.ts'].entrypointOwners).toContain(
      'src/options/index.ts'
    );
    expect(json.reachableSources['src/options/app/bootstrap.ts'].entrypointOwners).toContain(
      'src/options/index.ts'
    );
    expect(Object.values(json.configuredEntrypoints)).toEqual(
      expect.arrayContaining([
        'src/background/index.ts',
        'src/content/index.ts',
        'src/options/index.ts',
        'src/onboarding/index.ts',
        'src/options/stitch/styles/entries/options.css',
        'src/ui/stitch-runtime/styles/entries/clipper.css'
      ])
    );
    expect(Object.values(json.configuredEntrypoints)).not.toContain(
      'src/dev/interactionContractHarness.ts'
    );
    expect(
      Object.keys(json.reachableSources).filter((source) => source.startsWith('src/dev/'))
    ).toEqual([]);
    expect(json.requiredEntrypoints.missing).toEqual([]);
  });

  it('fails closed when required production entrypoints are missing', () => {
    const fixture = buildGraphFixture({
      'build/audit/options/index.js': productionOutputs['build/audit/options/index.js']
    });
    const { status, stdout, stderr } = fixture.run('--no-write-json');
    expect(status, stderr).toBe(1);
    expect(stdout).toContain('missing required entrypoint: src/background/index.ts');
    expect(stdout).toContain(
      'configured build entrypoint did not appear in metafile: src/offscreen/localVault.ts'
    );
    expect(existsSync(fixture.defaultReport)).toBe(false);
  });
});
