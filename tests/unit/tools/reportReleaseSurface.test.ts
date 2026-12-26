import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildZipFixture } from '../../utils/zipFixtureBuilder';

const scriptPath = resolve('tools/report-release-surface.mjs');

interface FixtureOptions {
  manifest: Record<string, unknown>;
  files?: string[];
}

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifest_version: 3,
    name: 'Fixture',
    version: '1.0.0',
    default_locale: 'en',
    action: {
      default_title: 'Fixture',
      default_icon: {
        16: 'icons/icon-16.png'
      }
    },
    icons: {
      16: 'icons/icon-16.png'
    },
    background: {
      service_worker: 'background/index.js'
    },
    options_ui: {
      page: 'options/index.html'
    },
    web_accessible_resources: [
      {
        resources: ['chunks/*'],
        matches: ['<all_urls>']
      }
    ],
    ...overrides
  };
}

function createDist({ manifest, files = [] }: FixtureOptions): string {
  const dir = mkdtempSync(join(tmpdir(), 'aiiinob-release-surface-'));
  writeFile(dir, 'manifest.json', JSON.stringify(manifest));

  for (const file of [
    '_locales/en/messages.json',
    'background/index.js',
    'chunks/shared.js',
    'icons/icon-16.png',
    'options/index.html',
    ...files
  ]) {
    writeFile(dir, file, '');
  }

  return dir;
}

function writeFile(root: string, relativePath: string, contents: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, 'utf8');
}

function writeZipArchive(root: string, relativePath: string, entries: string[]): string {
  return writeZipArchiveWithContents(
    root,
    relativePath,
    Object.fromEntries(entries.map((entry) => [entry, '']))
  );
}

function writeZipArchiveWithContents(
  root: string,
  relativePath: string,
  entries: Record<string, string>
): string {
  const archivePath = join(root, relativePath);
  writeFileSync(
    archivePath,
    buildZipFixture(Object.entries(entries).map(([path, content]) => ({ path, content })))
  );
  return archivePath;
}

function runReport(args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8'
  });
}

describe('report-release-surface', () => {
  it('reports the missing Firefox background script by index', () => {
    const dist = createDist({
      manifest: baseManifest({ background: { scripts: ['background/index.js', 'extra.js'] } })
    });

    try {
      const missing = runReport(['--dist', dist]);
      expect(missing.status).toBe(1);
      expect(missing.stdout).toContain(
        'missing manifest reference: background.scripts[1] -> extra.js'
      );
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it.each([
    { scripts: 'background/index.js' },
    { scripts: [] },
    { scripts: [''] },
    { scripts: [1] },
    { scripts: ['background/*.js'] },
    { scripts: ['background'] }
  ])('requires literal Firefox script files for $scripts', (background) => {
    const dist = createDist({ manifest: baseManifest({ background }) });
    try {
      const result = runReport(['--dist', dist]);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('background.scripts');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('fails when an action default popup target is missing', () => {
    const dist = createDist({
      manifest: baseManifest({
        action: {
          default_title: 'Fixture',
          default_icon: {
            16: 'icons/icon-16.png'
          },
          default_popup: 'popup.html'
        }
      })
    });

    try {
      const result = runReport(['--dist', dist]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('action.default_popup');
      expect(result.stdout + result.stderr).toContain('popup.html');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('fails when production dist contains forbidden harness HTML', () => {
    const dist = createDist({
      manifest: baseManifest(),
      files: ['interaction-contract-harness.html']
    });

    try {
      const result = runReport(['--dist', dist]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('interaction-contract-harness.html');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('fails when production dist contains forbidden harness JavaScript', () => {
    const dist = createDist({
      manifest: baseManifest(),
      files: ['runtime-observability-harness.js']
    });

    try {
      const result = runReport(['--dist', dist]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('runtime-observability-harness.js');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('fails when production dist contains dev-only pseudo-locale artifacts', () => {
    const dist = createDist({
      manifest: baseManifest(),
      files: ['_locales/qps-ploc/messages.json', 'chunks/qps-ploc-fixture.js']
    });

    try {
      const result = runReport(['--dist', dist]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('_locales/qps-ploc/messages.json');
      expect(result.stdout + result.stderr).toContain('chunks/qps-ploc-fixture.js');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('fails when production JavaScript contains dev-only pseudo-locale content', () => {
    const dist = createDist({ manifest: baseManifest() });
    writeFile(dist, 'chunks/shared.js', 'const locale = "qps-ploc"; const marker = "Çòːñƒ";');

    try {
      const result = runReport(['--dist', dist]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('chunks/shared.js');
      expect(result.stdout + result.stderr).toContain('qps-ploc');
      expect(result.stdout + result.stderr).toContain('Çòːñƒ');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('passes clean Chrome and Firefox fixture manifests', () => {
    const firefoxManifest = baseManifest({
      background: { scripts: ['./background/index.js'] },
      content_scripts: [
        {
          matches: ['<all_urls>'],
          js: ['content/index.js'],
          css: ['content/content.css']
        }
      ]
    });
    const chromeDist = createDist({ manifest: baseManifest() });
    const firefoxDist = createDist({
      manifest: firefoxManifest,
      files: ['content/index.js', 'content/content.css']
    });

    try {
      expect(runReport(['--dist', chromeDist]).status).toBe(0);
      const firefox = runReport(['--dist', firefoxDist]);
      expect(firefox.status).toBe(0);
      expect(firefox.stdout).toContain('background.scripts[0]');
    } finally {
      rmSync(chromeDist, { recursive: true, force: true });
      rmSync(firefoxDist, { recursive: true, force: true });
    }
  });

  it('fails when an archive contains a forbidden harness member even if dist is clean', () => {
    const dist = createDist({ manifest: baseManifest() });
    const archivePath = writeZipArchive(dist, 'fixture.zip', ['content-orchestrator-harness.html']);

    try {
      const result = runReport(['--dist', dist, '--archive', archivePath]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('content-orchestrator-harness.html');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('fails when an archive contains a dev-only pseudo-locale member', () => {
    const dist = createDist({ manifest: baseManifest() });
    const archivePath = writeZipArchive(dist, 'fixture.zip', [
      '_locales/qps-ploc/messages.json',
      'chunks/qps-ploc-fixture.js'
    ]);

    try {
      const result = runReport(['--dist', dist, '--archive', archivePath]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('_locales/qps-ploc/messages.json');
      expect(result.stdout + result.stderr).toContain('chunks/qps-ploc-fixture.js');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('fails when an archive contains dev-only pseudo-locale content', () => {
    const dist = createDist({ manifest: baseManifest() });
    const archivePath = writeZipArchiveWithContents(dist, 'fixture.zip', {
      'chunks/shared.js': 'const locale = "qps-ploc"; const marker = "Çòːñƒ";'
    });

    try {
      const result = runReport(['--dist', dist, '--archive', archivePath]);

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('chunks/shared.js');
      expect(result.stdout + result.stderr).toContain('qps-ploc');
      expect(result.stdout + result.stderr).toContain('Çòːñƒ');
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
