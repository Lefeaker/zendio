import { appendFileSync, mkdirSync, writeSync } from 'node:fs';
import { join } from 'node:path';

// Reporters also call this at process exit. Keep a single append per event so
// parallel shards never replace one another's evidence.
export function writeWatchLine(line) {
  try {
    if (process.env.CI) {
      writeSync(1, line);
    } else {
      const directory = join(process.cwd(), 'tmp', 'quality');
      mkdirSync(directory, { recursive: true });
      appendFileSync(join(directory, 'test-watch.jsonl'), line.slice(line.indexOf(' ') + 1));
    }
  } catch {
    // An unavailable observation log must not turn a pass into a failure or hide a failure.
    try {
      writeSync(2, '[zendio-watch] unable to write observation\n');
    } catch {
      // Both output streams may already have closed.
    }
  }
}
