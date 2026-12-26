import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { onTestFinished } from 'vitest';

export const scriptPath = resolve('tools/report-production-build-graph.mjs');

interface FixtureOutput {
  entryPoint?: string;
  inputs: Record<string, { bytesInOutput: number }>;
  imports?: { path: string; kind: string }[];
}

export function entry(entryPoint: string, ...extraInputs: string[]) {
  return {
    entryPoint,
    inputs: Object.fromEntries(
      [entryPoint, ...extraInputs].map((source) => [source, { bytesInOutput: 10 }])
    )
  };
}

export const productionOutputs = {
  'build/audit/background/index.js': entry('src/background/index.ts'),
  'build/audit/bridge/bilibili-player.js': entry(
    'src/content/video/platforms/bilibiliPlayerMain.ts',
    'src/content/video/platforms/bilibiliPlayerBridge.ts'
  ),
  'build/audit/bridge/bilibili-frame.js': entry(
    'src/content/video/platforms/bilibiliPlayerFrame.ts',
    'src/content/video/platforms/bilibiliPlayerBridge.ts'
  ),
  'build/audit/content/runtime.js': entry('src/content/index.ts'),
  'build/audit/local-vault-permission.js': entry(
    'src/content/runtime/localVaultPermissionFrame.ts'
  ),
  'build/audit/offscreen/local-vault.js': entry('src/offscreen/localVault.ts'),
  'build/audit/onboarding/index.js': entry('src/onboarding/index.ts'),
  'build/audit/options/index.js': entry('src/options/index.ts'),
  'build/audit/ui/stitch-runtime/styles/options.css': entry(
    'src/options/stitch/styles/entries/options.css'
  ),
  'build/audit/ui/stitch-runtime/styles/onboarding.css': entry(
    'src/options/stitch/styles/entries/onboarding.css'
  ),
  'build/audit/ui/stitch-runtime/styles/clipper.css': entry(
    'src/ui/stitch-runtime/styles/entries/clipper.css'
  ),
  'build/audit/ui/stitch-runtime/styles/reader.css': entry(
    'src/ui/stitch-runtime/styles/entries/reader.css'
  ),
  'build/audit/ui/stitch-runtime/styles/video.css': entry(
    'src/ui/stitch-runtime/styles/entries/video.css'
  ),
  'build/audit/ui/stitch-runtime/styles/prompt-task.css': entry(
    'src/ui/stitch-runtime/styles/entries/prompt-task.css'
  )
};

export function buildGraphFixture(outputs: Record<string, FixtureOutput>) {
  const cwd = mkdtempSync(join(tmpdir(), 'zendio-build-graph-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  // Keep the CLI's configured-entrypoint existence checks against the checkout.
  symlinkSync(resolve('src'), join(cwd, 'src'), 'junction');
  const sources = Object.values(outputs).flatMap((output) => Object.keys(output.inputs));
  const inputs = Object.fromEntries(sources.map((source) => [source, { bytes: 10 }]));
  writeFileSync(join(cwd, 'metafile.json'), JSON.stringify({ inputs, outputs }));
  return {
    cwd,
    defaultReport: join(cwd, 'build/reports/production-build-graph.json'),
    run(...args: string[]) {
      return spawnSync(
        process.execPath,
        [scriptPath, '--input-metafile', 'metafile.json', ...args],
        {
          cwd,
          encoding: 'utf8'
        }
      );
    }
  };
}
