import { spawn, type SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

export type RequestValue = string | boolean | string[] | null;

export function canonicalJsonBytes(value: Record<string, RequestValue>): Buffer {
  const sorted = Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
  );
  return Buffer.from(`${JSON.stringify(sorted, null, 2)}\n`);
}

export function cleanEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    HOME: process.env.HOME ?? tmpdir(),
    TMPDIR: tmpdir(),
    ...extra
  };
}

export function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'zendio-command-boundary-'));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  chmodSync(root, 0o700);
  return root;
}

export function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function installAttemptConfigs(attemptRoot: string) {
  const installRoot = join(attemptRoot, 'install');
  mkdirSync(installRoot, { mode: 0o700 });
  chmodSync(installRoot, 0o700);
  for (const name of ['npm-userconfig', 'npm-globalconfig']) {
    const path = join(installRoot, name);
    writeFileSync(path, '', { mode: 0o600 });
    chmodSync(path, 0o600);
  }
}

export function spawnAfter(
  action: () => void,
  afterClose?: () => void,
  onSpawn?: (child: ReturnType<typeof spawn>) => void
): typeof spawn {
  const operation = (command: string, args: readonly string[], options: SpawnOptions) => {
    action();
    const child = spawn(command, args, options);
    onSpawn?.(child);
    if (afterClose) child.once('close', afterClose);
    return child;
  };
  return operation as typeof spawn;
}
