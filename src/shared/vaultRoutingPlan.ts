import type { RoutingRule, VaultRouterConfig } from './types/vault';
import { MAX_PATTERN, routingTerms, type prepareUrlPattern } from './vaultRoutingLimits';

export type Entry = {
  rule: RoutingRule;
  terms: string[];
  // Lazy and scoped to this plan. A scan over more than 128 rules should
  // not evict every compiled matcher before the next scan starts.
  urlPattern?: ReturnType<typeof prepareUrlPattern>;
};
type Snapshot = { id: string; enabled?: boolean; rules?: RoutingRule[] };
type Plan = {
  legacy: RoutingRule[];
  vaults: Snapshot[];
  ordered: Entry[];
  firstKeyword?: (text: string) => number;
};
let latest: Plan | undefined;

// Options are cloned on each read. Match a snapshot of rule inputs, never a
// mutable object identity or a digest with collisions. Resolve credentials afresh.
function sameRules(a: RoutingRule[] = [], b: RoutingRule[] = []): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i],
      y = b[i];
    if (
      !x ||
      !y ||
      x.id !== y.id ||
      x.enabled !== y.enabled ||
      x.priority !== y.priority ||
      x.type !== y.type ||
      x.pattern !== y.pattern ||
      x.vaultId !== y.vaultId ||
      x.description !== y.description
    )
      return false;
  }
  return true;
}

export function routingPlan(config: VaultRouterConfig): Plan {
  const saved = latest;
  if (
    saved &&
    sameRules(saved.legacy, config.rules) &&
    saved.vaults.length === config.vaults.length &&
    saved.vaults.every((v, i) => {
      const next = config.vaults[i];
      return (
        next &&
        next.id === v.id &&
        (next.enabled !== false) === v.enabled &&
        sameRules(v.rules, next.rules)
      );
    })
  )
    return saved;
  const copy = (rules: RoutingRule[] = []) => rules.map((rule) => ({ ...rule }));
  const legacy = copy(config.rules);
  const vaults = config.vaults.map(({ id, enabled, rules }) => ({
    id,
    enabled: enabled !== false,
    rules: copy(rules)
  }));
  const ordered = orderedRoutingRules(config).map((source) => {
    const rule = { ...source };
    const terms =
      rule.type === 'url-pattern' || rule.pattern.length > MAX_PATTERN
        ? []
        : routingTerms(rule.type, rule.pattern);
    return { rule, terms };
  });
  const keywords = ordered.flatMap((entry) => (entry.rule.type === 'keyword' ? entry.terms : []));
  latest = { legacy, vaults, ordered };
  if (keywords.length >= 32 && keywords.reduce((n, k) => n + k.length, 0) <= 65536)
    latest.firstKeyword = keywordIndex(keywords);
  return latest;
}

export function orderedRoutingRules(config: VaultRouterConfig) {
  return getActiveRoutingRules(config).sort((a, b) => b.priority - a.priority);
}

export function getActiveRoutingRules(config: VaultRouterConfig): RoutingRule[] {
  const legacyRules = Array.isArray(config.rules) ? config.rules : [];
  const vaultRules = config.vaults
    .filter((vault) => vault.enabled !== false)
    .flatMap((vault) =>
      (vault.rules ?? []).map((rule) => ({ ...rule, vaultId: rule.vaultId ?? vault.id }))
    );
  const enabledIds = new Set(
    config.vaults.filter((vault) => vault.enabled !== false).map((vault) => vault.id)
  );
  const seen = new Set<string>();
  return [...legacyRules, ...vaultRules].filter((rule) => {
    if (rule.id) {
      if (seen.has(rule.id)) return false;
      seen.add(rule.id);
    }
    return rule.enabled && enabledIds.has(rule.vaultId);
  });
}

// Aho-Corasick over UTF-16 code units, like String.includes. Each state
// stores only the best rule-order rank, never the matched note or its offsets.
interface State {
  next: Map<string, State>;
  fallback?: State;
  rank: number;
}
function state(): State {
  return { next: new Map(), rank: Infinity };
}

function keywordIndex(terms: string[]) {
  const root = state();
  terms.forEach((term, rank) => {
    let node = root;
    for (let i = 0; i < term.length; i++) {
      const ch = term.charAt(i);
      let child = node.next.get(ch);
      if (!child) {
        child = state();
        node.next.set(ch, child);
      }
      node = child;
    }
    node.rank = Math.min(node.rank, rank);
  });

  function advance(node: State, ch: string): State {
    while (node.fallback && !node.next.has(ch)) node = node.fallback;
    return node.next.get(ch) ?? root;
  }

  const queue = [...root.next.values()];
  for (const node of queue) node.fallback = root;
  for (const node of queue) {
    for (const [ch, child] of node.next) {
      child.fallback = advance(node.fallback ?? root, ch);
      child.rank = Math.min(child.rank, child.fallback.rank);
      queue.push(child);
    }
  }
  return (text: string) => {
    let node = root;
    let best = Infinity;
    for (let i = 0; i < text.length && best !== 0; i++) {
      node = advance(node, text.charAt(i));
      best = Math.min(best, node.rank);
    }
    return best;
  };
}
