import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildGraphFixture, entry, productionOutputs } from './fixtures/productionBuildGraph';

describe('production build graph report', () => {
  it.each(['absent', 'unchanged'])(
    'reports reachable sources with --no-write-json and leaves the default report %s',
    (state) => {
      const fixture = buildGraphFixture({
        ...productionOutputs,
        'build/audit/options/index.js': entry(
          'src/options/index.ts',
          'src/options/widgets/fake.ts'
        ),
        'build/audit/content-orchestrator-harness.js': entry(
          'src/dev/contentOrchestratorHarness.ts'
        ),
        'build/audit/interaction-contract-harness.js': entry(
          'src/dev/interactionContractHarness.ts'
        ),
        'build/audit/runtime-observability-harness.js': entry(
          'src/dev/runtimeObservabilityHarness.ts'
        ),
        'build/audit/local-vault-write-harness.js': entry('src/dev/localVaultWriteHarness.ts')
      });
      const previous = '{"owner":"another audit"}\n';
      if (state === 'unchanged') {
        mkdirSync(dirname(fixture.defaultReport), { recursive: true });
        writeFileSync(fixture.defaultReport, previous);
      }

      const { status, stdout, stderr } = fixture.run('--no-write-json');
      expect(status, stderr).toBe(0);
      expect(stdout).toContain('Production Build Graph Report');
      // Both player entrypoints import the same bridge. Count it once.
      expect(stdout).toContain('Source count: 20');
      expect(stdout).toContain('src/content/video/platforms/bilibiliPlayerBridge.ts');
      expect(stdout).toContain('src/options/widgets/fake.ts');
      expect(stdout).toContain('src/dev/contentOrchestratorHarness.ts');
      if (state === 'unchanged') {
        expect(readFileSync(fixture.defaultReport, 'utf8')).toBe(previous);
      } else {
        expect(existsSync(fixture.defaultReport)).toBe(false);
      }
    }
  );
});
