import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

// Route the current file, including mixed runs and shards. Unknown suites
// retain the product fixtures, which must be ready before test imports.
const unitRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../unit');
const { testPath } = expect.getState();
const suite = testPath && isAbsolute(testPath) && relative(unitRoot, testPath).split(sep)[0];

if (suite !== 'tools' && suite !== 'scripts') {
  await import('./productSetup');
}
