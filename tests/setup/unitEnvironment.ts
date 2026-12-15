import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

const unitRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../unit');
const ruleDirectories = new Set(['capabilities', 'config', 'i18n', 'schemas', 'yaml-config']);

// Inspect the current file, never the CLI filters. Mixed runs, unknown paths
// and integration suites must retain their own fixtures.
export function isNodeOnlyUnit(): boolean {
  const { testPath } = expect.getState();
  if (!testPath || !isAbsolute(testPath)) return false;
  const [suite, directory, ...nested] = relative(unitRoot, dirname(testPath)).split(sep);
  if (suite === 'tools' || suite === 'scripts') return true;
  return suite === 'shared' && !!directory && !nested.length && ruleDirectories.has(directory);
}
