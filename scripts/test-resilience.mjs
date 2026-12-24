import { main } from './run-bounded-command.mjs';

const result = await main([
  '--profile',
  'vitest-v1',
  '--',
  'run',
  '--config',
  'vitest.unit.config.ts',
  'tests/unit/background/sessionDraftSequence.test.ts'
]);
if (!result.ok) process.exitCode = result.exitCode || 1;
