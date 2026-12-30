import { OptionsMutationError } from '../types/optionsMutationMessages';
import { orderedRoutingRules } from '../vaultRoutingPlan';
import type { PlainStructuredObject as Item } from './losslessObjectBoundaryTypes';
import { record } from './routingCopies';
import { filterRouting, portableBackup, routingRows } from './routingSelection';
import { decodeStoredOptions } from './storedOptionsCodec';

export class RoutingOrderConflict extends OptionsMutationError {
  constructor(readonly positions: number[]) {
    super('OPTIONS_REPLACEMENT_REJECTED');
  }
}

function rules(value: Item) {
  return routingRows(value).flatMap((row) =>
    Array.isArray(row.rules) ? row.rules.filter(record) : []
  );
}

// Carry occurrence numbers through the real codec, including legacy folding
// and duplicate vault normalization. Description is ignored by matching. This
// projection never enters the writer, the exported rules or the UI.
function projectedOrder(source: Item, keep?: Set<number>) {
  if (!record(source.vaultRouter)) return [];
  const projection = { vaultRouter: structuredClone(source.vaultRouter) };
  rules(projection).forEach((rule, i) => {
    rule.description = String(i);
  });
  const router = decodeStoredOptions(projection).runtime.vaultRouter;
  if (!router) return [];
  if (keep)
    for (const row of [router, ...router.vaults]) {
      if (row.rules) row.rules = row.rules.filter((r) => keep.has(Number(r.description)));
    }
  return orderedRoutingRules(router).map((rule) => ({
    position: Number(rule.description),
    priority: rule.priority
  }));
}

export function activePositions(source: Item) {
  return new Set(projectedOrder(source).map((r) => r.position));
}

type Entry = { position: number; priority: number };
type Adjustment = { position: number; from: number; to: number };

// A descent in the new stable order requires one integer step. Keep the
// median run unchanged to minimize the sum of shifts, within adjacent bands.
function restoreTies(wanted: Entry[], actual: Entry[]) {
  const rank = new Map(actual.map((r, i) => [r.position, i]));
  const adjustments: Adjustment[] = [];
  for (let start = 0; start < wanted.length; ) {
    const first = wanted[start];
    if (!first) break;
    const p = first.priority;
    let previous = -1,
      steps = 0,
      end = start;
    const runs: number[] = [];
    while (wanted[end]?.priority === p) {
      const index = rank.get(wanted[end]?.position ?? -1);
      if (index === undefined) throw new RoutingOrderConflict([first.position]);
      if (index < previous) steps++;
      runs.push(steps);
      previous = index;
      end++;
    }
    if (steps) {
      const high = wanted[start - 1]?.priority ?? Infinity;
      const low = wanted[end]?.priority ?? -Infinity;
      const min = Math.max(0, low + 1 - p + steps, Number.MIN_SAFE_INTEGER - p + steps);
      const max = Math.min(steps, high - 1 - p, Number.MAX_SAFE_INTEGER - p);
      if (max < min)
        throw new RoutingOrderConflict(wanted.slice(start, end).map((r) => r.position));
      const offset = Math.max(min, Math.min(max, runs[Math.floor(runs.length / 2)] ?? 0));
      wanted.slice(start, end).forEach(({ position }, i) => {
        const to = p + offset - (runs[i] ?? 0);
        if (to !== p) adjustments.push({ position, from: p, to });
      });
    }
    start = end;
  }
  return adjustments;
}

export function selectedRouting(source: Item, positions: number[]) {
  const subset = filterRouting(source, positions);
  const wanted = projectedOrder(source, new Set(positions));
  const project = () =>
    projectedOrder(subset).map(({ position, priority }) => ({
      position: positions[position] ?? -1,
      priority
    }));
  const actual = project();
  const active = new Set(actual.map((r) => r.position));
  const intended = new Set(wanted.map((r) => r.position));
  const mismatch = [...new Set([...active, ...intended])].filter(
    (i) => active.has(i) !== intended.has(i)
  );
  if (mismatch.length) {
    const original = rules(source);
    const ids = new Set(mismatch.map((i) => original[i]?.id));
    throw new RoutingOrderConflict(positions.filter((i) => ids.has(original[i]?.id)));
  }
  const adjustments = restoreTies(wanted, actual);
  const selected = rules(subset);
  for (const { position, to } of adjustments) {
    const rule = selected[positions.indexOf(position)];
    if (!rule || !Number.isSafeInteger(to)) throw new RoutingOrderConflict([position]);
    rule.priority = to;
  }
  const final = adjustments.length ? project() : actual;
  if (
    wanted.some(
      (r, i) =>
        final[i]?.position !== r.position ||
        (i > 0 &&
          wanted[i - 1]?.priority !== r.priority &&
          (final[i - 1]?.priority ?? 0) <= (final[i]?.priority ?? 0))
    )
  )
    throw new RoutingOrderConflict(adjustments.map((r) => r.position));
  return { value: portableBackup(subset), adjustments };
}
