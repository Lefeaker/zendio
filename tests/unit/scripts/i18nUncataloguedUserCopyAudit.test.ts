import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { useProductionGraph } from '../../utils/productionGraphFixture';

interface AuditFinding {
  file: string;
  line: number;
  kind: 'english-literal' | 'translation-fallback' | 'descriptor-boundary';
  category: string;
  classification: 'unexpected' | 'allowlisted';
  literal: string;
  message: string;
}

interface AuditResult {
  ok: boolean;
  usedProductionBuildGraph: boolean;
  findings: AuditFinding[];
  unexpectedFindings: AuditFinding[];
  staleAllowlistEntries: Array<{
    id: string;
    path: string;
    missingRequiredMetadata?: boolean;
    missingLocator?: boolean;
  }>;
}

interface AllowlistRule {
  id: string;
  path: string;
  line?: number;
  pattern?: string;
  category: string;
  reason: string;
  ownerPlan: string;
  revisit: string;
  literalIncludes?: string[];
  findingKinds?: string[];
}

type ScanFn = (options: {
  root: string;
  allowlist?: { rules: AllowlistRule[] };
  productionGraphPath?: string;
}) => Promise<AuditResult>;
interface AuditModule {
  scanI18nUncataloguedUserCopy: ScanFn;
}

const tempDirs: string[] = [];
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

async function loadAuditModule(): Promise<AuditModule> {
  const auditModule = await import('../../../scripts/audit-i18n-uncatalogued-user-copy.mjs');
  return {
    scanI18nUncataloguedUserCopy: auditModule.scanI18nUncataloguedUserCopy
  };
}

async function createProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'aiiinob-i18n-uncatalogued-copy-'));
  tempDirs.push(root);

  for (const [relativePath, source] of Object.entries(files)) {
    const fullPath = join(root, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, source, 'utf8');
  }

  return root;
}

async function scanProject(
  files: Record<string, string>,
  allowlist: AllowlistRule[] = [],
  options: { productionGraphPath?: string } = {}
): Promise<AuditResult> {
  const root = await createProject(files);
  const { scanI18nUncataloguedUserCopy } = await loadAuditModule();
  return scanI18nUncataloguedUserCopy({
    root,
    allowlist: { rules: allowlist },
    ...options
  });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('audit-i18n-uncatalogued-user-copy', () => {
  it('flags production English UI literals in user-visible object fields', async () => {
    const result = await scanProject({
      'src/content/runtime/clipPrompt.ts': `export const prompt = { label: 'Save this page now' };\n`
    });

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings).toHaveLength(1);
    expect(result.unexpectedFindings[0]).toMatchObject({
      file: 'src/content/runtime/clipPrompt.ts',
      kind: 'english-literal',
      category: 'uncatalogued-ui-copy'
    });
  });

  it('flags numbered English UI titles as uncatalogued copy', async () => {
    const result = await scanProject({
      'src/options/stitch/content.ts': [
        `export const pluginSetup = {`,
        `  title: '1. Install Local REST API in Obsidian'`,
        `};`
      ].join('\n')
    });

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings).toHaveLength(1);
    expect(result.unexpectedFindings[0]).toMatchObject({
      file: 'src/options/stitch/content.ts',
      kind: 'english-literal',
      category: 'uncatalogued-ui-copy',
      literal: '1. Install Local REST API in Obsidian'
    });
  });

  it('flags English defaultMessage fallback passed to normalizeToAppError', async () => {
    const result = await scanProject({
      'src/content/runtime/clipFlow.ts': [
        `import { normalizeToAppError } from '../../shared/errors';`,
        `export const error = normalizeToAppError(new Error('boom'), {`,
        `  code: 'CONTENT_CLIP_FAILURE',`,
        `  domain: 'content',`,
        `  defaultMessage: 'Clip failed unexpectedly.'`,
        `});`
      ].join('\n')
    });

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings).toHaveLength(1);
    expect(result.unexpectedFindings[0]).toMatchObject({
      file: 'src/content/runtime/clipFlow.ts',
      kind: 'descriptor-boundary',
      category: 'descriptor-boundary',
      literal: 'Clip failed unexpectedly.'
    });
  });

  it('flags subtitle, hint, and body fields when they carry production-visible English copy', async () => {
    const result = await scanProject({
      'src/options/stitch/content.ts': [
        `export const surface = {`,
        `  subtitle: 'Component Preview',`,
        `  hint: 'Selection dialog after highlighting text',`,
        `  body: 'The extension does not upload clipped page content.'`,
        `};`
      ].join('\n')
    });

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings.map((finding) => finding.literal)).toEqual([
      'Component Preview',
      'Selection dialog after highlighting text',
      'The extension does not upload clipped page content.'
    ]);
    expect(
      result.unexpectedFindings.every((finding) => finding.category === 'uncatalogued-ui-copy')
    ).toBe(true);
  });

  it('does not flag localized overlay fields that carry descriptor siblings', async () => {
    const result = await scanProject({
      'src/options/stitch/schema/localizedOverlay.ts': [
        `export const surface = {`,
        `  subtitle: 'Component Preview',`,
        `  subtitleDescriptor: { key: 'preview.component.subtitle' },`,
        `  hint: 'Selection dialog after highlighting text',`,
        `  hintDescriptor: { key: 'preview.selection.hint' },`,
        `  body: 'The extension does not upload clipped page content.',`,
        `  bodyDescriptor: { key: 'privacy.body' }`,
        `};`
      ].join('\n')
    });

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it('ignores technical identifiers, URLs, class names, icon names, and analytics event names', async () => {
    const result = await scanProject({
      'src/background/services/analyticsEvents.ts': [
        `export const url = 'https://example.com/docs';`,
        `export const event = { eventName: 'runtime_harness_open', category: 'usage' };`,
        `export const view = { className: 'aobx-button-row', icon: 'download', id: 'clipper-dialog' };`,
        `export const classByTone = { error: 'alert alert-error mt-3' };`,
        `export const status = { message: 'HTTP 200 OK', error: 'CONTENT_CLIP_FAILURE TIMEOUT_504' };`
      ].join('\n')
    });

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it('ignores CSS assigned to a style element textContent', async () => {
    const result = await scanProject({
      'src/content/runtime/localVaultPermissionFrame.ts': [
        `const style = document.createElement('style');`,
        "style.textContent = '.permission-shell { font-family: system-ui, sans-serif; }';"
      ].join('\n')
    });

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it('flags English translation fallback arguments', async () => {
    const result = await scanProject({
      'src/options/stitch/schema/example.ts': `export const title = context.t('save.title', 'Save this page now');\n`
    });

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings[0]).toMatchObject({
      file: 'src/options/stitch/schema/example.ts',
      kind: 'translation-fallback'
    });
  });

  it('scans HTML text nodes without treating attributes or style rules as copy', async () => {
    const result = await scanProject({
      'public/local-vault-permission.html': [
        '<html lang="en" class="aobx-preview">',
        '<head>',
        '  <style>',
        '    .permission-shell { font-family: system-ui, sans-serif; }',
        '  </style>',
        '  <title>Local vault permission</title>',
        '</head>',
        '<body>',
        '  <button class="btn primary">Grant local vault access</button>',
        '</body>',
        '</html>'
      ].join('\n')
    });

    expect(result.unexpectedFindings.map((finding) => finding.literal)).toEqual([
      'Local vault permission',
      'Grant local vault access'
    ]);
  });

  it('excludes public harness HTML declared as excluded by the production graph', async () => {
    const result = await scanProject(
      {
        'build/reports/production-build-graph.json': JSON.stringify({
          reachableSources: {},
          excludedHarnessEntrypoints: {
            'content-orchestrator-harness': 'src/dev/contentOrchestratorHarness.ts'
          }
        }),
        'public/content-orchestrator-harness.html':
          '<h1>Content Orchestrator Harness</h1><p>Open the development harness.</p>',
        'public/local-vault-permission.html': '<title>Local vault permission</title>'
      },
      [],
      { productionGraphPath: 'build/reports/production-build-graph.json' }
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      file: 'public/local-vault-permission.html',
      literal: 'Local vault permission'
    });
  });

  it('flags descriptor-boundary English payloads without descriptor siblings', async () => {
    const result = await scanProject({
      'src/background/pipelines/connectionResult.ts': [
        'export const payload = {',
        `  message: 'Connection failed. Check your token.',`,
        '  ok: false',
        '};'
      ].join('\n')
    });

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings[0]).toMatchObject({
      file: 'src/background/pipelines/connectionResult.ts',
      kind: 'descriptor-boundary'
    });
  });

  it('does not flag descriptor-boundary literals when a descriptor sibling is present', async () => {
    const result = await scanProject({
      'src/background/pipelines/connectionResult.ts': [
        'export const payload = {',
        `  message: 'Connection failed. Check your token.',`,
        `  messageDescriptor: { key: 'connection.failed', params: { channel: 'https' } },`,
        '  ok: false',
        '};'
      ].join('\n')
    });

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it('fails on stale allowlist entries', async () => {
    const result = await scanProject(
      {
        'src/content/runtime/clipPrompt.ts': `export const prompt = { label: 'Save' };\n`
      },
      [
        {
          id: 'stale-entry',
          path: 'src/content/runtime/clipPrompt.ts',
          category: 'retained-copy',
          reason: 'stale test entry',
          ownerPlan: 'follow-up',
          revisit: 'remove once literal disappears',
          literalIncludes: ['Missing literal'],
          findingKinds: ['english-literal']
        }
      ]
    );

    expect(result.ok).toBe(false);
    expect(result.staleAllowlistEntries).toHaveLength(1);
    expect(result.staleAllowlistEntries[0]).toMatchObject({
      id: 'stale-entry',
      missingRequiredMetadata: false,
      missingLocator: false
    });
  });

  it('fails on allowlist entries with missing required metadata', async () => {
    const result = await scanProject(
      {
        'src/content/runtime/clipPrompt.ts': `export const prompt = { label: 'Save this page now' };\n`
      },
      [
        {
          id: 'missing-reason',
          path: 'src/content/runtime/clipPrompt.ts',
          category: 'retained-copy',
          reason: '',
          ownerPlan: 'follow-up',
          revisit: 'fill in reason',
          line: 1,
          literalIncludes: ['Save this page now'],
          findingKinds: ['english-literal']
        }
      ]
    );

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings).toHaveLength(1);
    expect(result.staleAllowlistEntries[0]).toMatchObject({
      id: 'missing-reason',
      missingRequiredMetadata: true,
      missingLocator: false
    });
  });

  it('fails on broad allowlist entries without a stable locator', async () => {
    const result = await scanProject(
      {
        'src/content/runtime/clipPrompt.ts': `export const prompt = { label: 'Save this page now' };\n`
      },
      [
        {
          id: 'path-only',
          path: 'src/content/runtime/clipPrompt.ts',
          category: 'retained-copy',
          reason: 'path-only rules are too broad',
          ownerPlan: 'follow-up',
          revisit: 'replace with stable locator'
        }
      ]
    );

    expect(result.ok).toBe(false);
    expect(result.unexpectedFindings).toHaveLength(1);
    expect(result.staleAllowlistEntries[0]).toMatchObject({
      id: 'path-only',
      missingRequiredMetadata: false,
      missingLocator: true
    });
  });

  it.each(['\n', '\r\n'])(
    'preserves source coordinates and snippets with %j line endings',
    async (newline) => {
      const firstLine = `  label: 'Save this page now',`;
      const secondLine = `  title: 'Choose another folder'`;
      const result = await scanProject({
        'src/content/prompt.ts': ['export const prompt = {', firstLine, '', secondLine, '};'].join(
          newline
        ),
        'src/content/other.ts': `export const other = { label: 'Open the saved note' };${newline}`
      });

      expect(result.findings).toHaveLength(3);
      expect(result.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            file: 'src/content/prompt.ts',
            line: 2,
            column: 10,
            literal: 'Save this page now',
            snippet: firstLine.trim()
          }),
          expect.objectContaining({
            file: 'src/content/prompt.ts',
            line: 4,
            column: 10,
            literal: 'Choose another folder',
            snippet: secondLine.trim()
          }),
          expect.objectContaining({
            file: 'src/content/other.ts',
            line: 1,
            column: 31,
            literal: 'Open the saved note',
            snippet: `export const other = { label: 'Open the saved note' };`
          })
        ])
      );
    }
  );

  it('reads fresh snippets and allowlist matches after the same file changes', async () => {
    const file = 'src/content/prompt.ts';
    const root = await createProject({
      [file]: `export const prompt = { label: 'Save this page now' }; // retained-copy\n`
    });
    const { scanI18nUncataloguedUserCopy } = await loadAuditModule();
    const options = {
      root,
      allowlist: {
        rules: [
          {
            id: 'retained-copy',
            path: file,
            pattern: 'retained-copy',
            category: 'retained-copy',
            reason: 'Exercise snippet matching',
            ownerPlan: 'test',
            revisit: 'test fixture'
          }
        ]
      }
    };
    const before = await scanI18nUncataloguedUserCopy(options);
    expect(before.ok).toBe(true);
    expect(before.findings[0]).toMatchObject({ line: 1, classification: 'allowlisted' });

    const changedLine = `export const prompt = { label: 'Choose another folder' };`;
    await writeFile(join(root, file), `\n${changedLine}\n`, 'utf8');
    const after = await scanI18nUncataloguedUserCopy(options);
    expect(after.ok).toBe(false);
    expect(after.unexpectedFindings).toHaveLength(1);
    expect(after.unexpectedFindings[0]).toMatchObject({
      line: 2,
      column: 32,
      snippet: changedLine,
      literal: 'Choose another folder'
    });
    expect(after.staleAllowlistEntries).toHaveLength(1);
  });

  describe('production graph', { meta: { watch: 'uncatalogued-scan' } }, () => {
    const graphPath = useProductionGraph(repoRoot);
    it('produces explainable current-tree output', async () => {
      // Run the real scanner in Node, as preflight does. V8 coverage instruments
      // TypeScript parsing for the entire tree but only reports src/**/*.ts.
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `import {scanI18nUncataloguedUserCopy} from './scripts/audit-i18n-uncatalogued-user-copy.mjs';
           const result = await scanI18nUncataloguedUserCopy({productionGraphPath: process.argv[1]});
           process.stdout.write(JSON.stringify(result));`,
          graphPath()
        ],
        { cwd: repoRoot }
      );
      const field = z.string().min(1);
      const report = z.object({
        usedProductionBuildGraph: z.literal(true),
        scannedFiles: z.number().positive(),
        staleAllowlistEntries: z.array(z.never()),
        findings: z.array(
          z.object({
            file: field,
            line: z.number().positive(),
            kind: field,
            category: field,
            message: field,
            literal: field
          })
        )
      });
      expect(report.parse(JSON.parse(stdout)).usedProductionBuildGraph).toBe(true);
    });
  });
});
