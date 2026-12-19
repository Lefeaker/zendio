import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename } from 'node:path';
import type { TestCase, TestResult, TestStep } from '@playwright/test/reporter';

export const lifecycleFile = 'sessionLifecycleRecovery.browser.test.ts';
export const notebookFile = 'sessionNotebookRecovery.browser.test.ts';

function snapshot() {
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  return {
    atMs: Math.round(performance.now()),
    rssKiB: Math.round(memory.rss / 1024),
    heapKiB: Math.round(memory.heapUsed / 1024),
    peakKiB: process.resourceUsage().maxRSS,
    cpuMs: Math.round((cpu.user + cpu.system) / 1000)
  };
}

// Read only parent IDs and resident sizes. Include descendants at any depth,
// never the surrounding CI agent or unrelated jobs.
export function treeSample(root: number, entries: string[], status: (pid: number) => string) {
  const children = new Map<number, number[]>();
  const sizes = new Map<number, number>();
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    try {
      const info = status(pid);
      const parent = info.match(/^PPid:\s+(\d+)/m);
      const rss = info.match(/^VmRSS:\s+(\d+) kB/m);
      if (!parent || !rss) continue;
      const parentId = Number(parent[1]);
      const group = children.get(parentId) ?? [];
      group.push(pid);
      children.set(parentId, group);
      sizes.set(pid, Number(rss[1]));
    } catch {
      // A short-lived process can disappear between enumeration and read.
    }
  }
  if (!sizes.has(root)) return;
  const tree = new Set([root]);
  let rssKiB = 0;
  for (const pid of tree) {
    rssKiB += sizes.get(pid) ?? 0;
    for (const child of children.get(pid) ?? []) tree.add(child);
  }
  return { rssKiB, processes: tree.size };
}

const phases = new Set([
  'prepare',
  'submit',
  'durable',
  'stop',
  'reload',
  'inject',
  'worker',
  'notice',
  'verify',
  'close'
]);
const sinks = ['downloads', 'local', 'rest'];

export function interruptionTiming(
  tags: string[],
  result: Pick<TestResult, 'steps' | 'duration' | 'status' | 'retry'>
) {
  const destination = sinks.find((sink) => tags.includes('@recovery/interruption/' + sink));
  if (!destination) return;
  const phasesMs: Record<string, number> = {};
  let longestMs = 0;
  let longestLine: number | undefined;
  function visit(step: TestStep) {
    if (step.category === 'pw:api' && step.duration > longestMs) {
      longestMs = step.duration;
      longestLine = step.location?.line;
    }
    step.steps.forEach(visit);
  }
  for (const step of result.steps) {
    if (step.category === 'test.step' && phases.has(step.title))
      phasesMs[step.title] = step.duration;
    if (step.category === 'hook' && step.title === 'Before Hooks') phasesMs.setup = step.duration;
    if (step.category === 'hook' && step.title === 'After Hooks') phasesMs.teardown = step.duration;
    visit(step);
  }
  return {
    event: 'recovery',
    destination,
    retry: result.retry,
    status: result.status,
    durationMs: result.duration,
    phasesMs,
    longestMs,
    longestLine
  };
}

export class StateMetrics {
  private readonly collected = snapshot();
  private first?: ReturnType<typeof snapshot>;
  private timer?: NodeJS.Timeout;
  private samples = 0;
  private peak?: { rssKiB: number; processes: number; atMs: number };
  private readonly files = new Map<
    string,
    { group: string; attempts: number; durationMs: number; last: ReturnType<typeof snapshot> }
  >();
  private maxStepChars = 0;

  constructor(private readonly loaded: ReturnType<typeof snapshot> = snapshot()) {
    if (process.platform !== 'linux') return;
    const sample = () => {
      try {
        const point = treeSample(process.pid, readdirSync('/proc'), (pid) =>
          readFileSync('/proc/' + pid + '/status', 'utf8')
        );
        if (!point) return;
        this.samples++;
        if (!this.peak || point.rssKiB > this.peak.rssKiB)
          this.peak = { ...point, atMs: Math.round(performance.now()) };
      } catch {
        // A restricted procfs must not affect the test result.
      }
    };
    sample();
    this.timer = setInterval(sample, 2000).unref();
  }

  static snapshot = snapshot;

  begin() {
    this.first ??= snapshot();
  }

  endAttempt(test: TestCase, result: TestResult) {
    const file = basename(test.location.file);
    const group =
      file === lifecycleFile ? 'lifecycle' : file === notebookFile ? 'notebook' : 'other';
    const prev = this.files.get(file);
    this.files.set(file, {
      group,
      attempts: (prev?.attempts ?? 0) + 1,
      durationMs: (prev?.durationMs ?? 0) + result.duration,
      last: snapshot()
    });
    const size = (step: TestStep) => {
      this.maxStepChars = Math.max(this.maxStepChars, step.title.length);
      step.steps.forEach(size);
    };
    result.steps.forEach(size);
  }

  finish() {
    clearInterval(this.timer);
    return {
      event: 'resources',
      loaded: this.loaded,
      collected: this.collected,
      first: this.first,
      finished: snapshot(),
      files: Array.from(this.files, ([file, summary]) => ({
        id: createHash('sha256').update(file).digest('hex').slice(0, 12),
        ...summary
      })),
      maxStepChars: this.maxStepChars,
      treeSamples: this.samples,
      treePeak: this.peak
    };
  }
}
