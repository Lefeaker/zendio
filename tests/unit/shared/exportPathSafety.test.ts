import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePath } from '../../../src/background/pathResolver';
import { generateClipperTitle } from '../../../src/content/clipper/utils/datetime';
import { DEFAULT_OPTIONS } from '../../../src/shared/config/defaultOptions';
import { resolveExportPath, toDownloadsFilename } from '../../../src/shared/exportDestination';
import {
  writeIntoDirectory,
  type FileSystemDirectoryHandleLike
} from '../../../src/platform/chrome/localVaultCore';
import type { ClipPayload } from '../../../src/shared/types';

const classification = { status: 'success' as const, topics: [], tags: [] };
const resolvers = [
  {
    name: 'background',
    resolve: (payload: ClipPayload) =>
      resolvePath(DEFAULT_OPTIONS.templates, payload, classification)
  },
  {
    name: 'preview',
    resolve: (payload: ClipPayload) =>
      resolveExportPath(DEFAULT_OPTIONS.templates, payload, classification)
  }
];

afterEach(() => vi.useRealTimers());

it('leaves unknown and inherited property names literal in the template', () => {
  const templates = {
    ...DEFAULT_OPTIONS.templates,
    article: '{unknown}/{constructor}/{__proto__}/{title}.md'
  };
  const payload = { type: 'article', title: 'Literal {yyyy}', markdown: 'body' };
  const expected = '{unknown}/{constructor}/{__proto__}/Literal {yyyy}.md';
  expect(resolveExportPath(templates, payload, classification)).toBe(expected);
  expect(resolvePath(templates, payload, classification)).toBe(expected);
});

describe.each(resolvers)('$name export paths', ({ resolve }) => {
  it.each([
    { name: 'ASCII', pageTitle: 'A'.repeat(180) },
    { name: 'CJK', pageTitle: '长标题'.repeat(80) },
    { name: 'surrogate pairs', pageTitle: '😀'.repeat(100) }
  ])(
    'retains both long-title fragment bodies and the Markdown extension: $name',
    async ({ pageTitle }) => {
      const files = new Map<string, string>();
      const root: FileSystemDirectoryHandleLike = {
        name: 'Test Vault',
        getDirectoryHandle() {
          return Promise.resolve(root);
        },
        getFileHandle(name) {
          return Promise.resolve({
            createWritable() {
              let pending = '';
              return Promise.resolve({
                write(content: string | Blob | ArrayBuffer | Uint8Array) {
                  pending = String(content);
                  return Promise.resolve();
                },
                close() {
                  files.set(name, pending);
                  return Promise.resolve();
                }
              });
            }
          });
        }
      };
      for (const [time, body] of [
        ['10:00:00', 'first fragment'],
        ['11:30:00', 'second fragment']
      ]) {
        const path = resolve({
          type: 'clipper',
          title: generateClipperTitle(pageTitle, new Date(`2026-11-08T${time}`)),
          markdown: body
        });
        const filename = toDownloadsFilename(path);
        expect(filename).toMatch(/2026-11-08[Tt]\d{2}_\d{2}_\d{2}-op_[a-z0-9]{6,24}\.md$/u);
        expect(filename).toBe(path.split('/').at(-1));
        expect(() => encodeURI(filename)).not.toThrow();
        await writeIntoDirectory(root, path, body);
      }
      expect([...files.values()]).toEqual(['first fragment', 'second fragment']);
    }
  );

  it.each([
    'Understanding $& in JS',
    "Dollar $' suffix",
    'Dollar $` prefix',
    'Literal {yyyy} and {ss}'
  ])('inserts title literally: %s', (title) => {
    const path = resolve({ type: 'clipper', title, markdown: 'body' });
    expect(path.split('/').at(-1)).toBe(`${title}.md`);
  });

  it('uses the frozen export timestamp in both preview and writing', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T01:00:00'));
    expect(
      resolve({
        type: 'clipper',
        title: 'Saved intent',
        markdown: 'body',
        meta: { exportStartedAt: new Date('2026-11-08T23:59:59').getTime() }
      })
    ).toBe('Fragments/2026/11/08/Saved intent.md');
  });
});
