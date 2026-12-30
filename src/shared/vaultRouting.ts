import { ambiguousAutomaticTarget } from './config/vaultRouterIdentity';
import type { ClipContext, RoutingRule, VaultConfig, VaultRouterConfig } from './types/vault';

import {
  prepareUrlPattern,
  MAX_URL,
  RoutingBudget,
  VaultRoutingLimitError
} from './vaultRoutingLimits';
export { validRoutingPattern, VaultRoutingLimitError } from './vaultRoutingLimits';

import { routingPlan, type Entry } from './vaultRoutingPlan';
export { getActiveRoutingRules } from './vaultRoutingPlan';

type Match = { vault: VaultConfig; rule: RoutingRule };
export type UrlBatch = { url: string; patterns: string[] };
export type EvaluateUrls = (batch: UrlBatch) => Promise<number>;
export type AutomaticVault = { vault: VaultConfig | null };

function findMatch(
  config: VaultRouterConfig,
  context: ClipContext,
  pending?: Entry[]
): Match | null {
  const budget = new RoutingBudget();
  let text: string | undefined;
  let domain: string | undefined;
  const plan = routingPlan(config);
  let firstKeyword: number | undefined;
  let rank = 0;
  for (const entry of plan.ordered) {
    const { rule, terms } = entry;
    budget.checkRule(rule.pattern);
    let matched = false;
    if (rule.type === 'keyword') {
      if (text === undefined) {
        budget.charge(context.title.length + context.content.length);
        text = (context.title + ' ' + context.content).toLowerCase();
        firstKeyword = plan.firstKeyword?.(text);
      }
      for (const term of terms) {
        if (firstKeyword === undefined) budget.charge(text.length);
        if (firstKeyword === undefined ? text.includes(term) : rank++ === firstKeyword) {
          matched = true;
          break;
        }
      }
    } else if (rule.type === 'domain') {
      budget.charge(context.domain.length);
      domain ??= context.domain.trim().toLowerCase();
      if (!domain) continue;
      for (const term of terms) {
        budget.charge(domain.length);
        if (matchesDomainPattern(term, domain)) {
          matched = true;
          break;
        }
      }
    } else if (rule.type === 'url-pattern') {
      const regex = (entry.urlPattern ??= prepareUrlPattern(rule.pattern));
      if (regex === 'invalid') continue;
      if (regex === 'limited' || context.url.length > MAX_URL) throw new VaultRoutingLimitError();
      budget.charge(context.url.length);
      if (pending && /[.*+?^$(){}|[\\]/.test(rule.pattern)) {
        pending.push(entry);
        continue;
      }
      matched = regex.test(context.url);
    }
    if (matched) {
      const vault = config.vaults.find((candidate) => candidate.id === rule.vaultId);
      if (vault) return { vault, rule: { ...rule } };
    }
  }
  return null;
}

export function selectMatchingVault(config: VaultRouterConfig, context: ClipContext): Match | null {
  const match = findMatch(config, context);
  requireUnambiguous(config, match?.vault ?? getDefaultRoutingVault(config));
  return match;
}

function requireUnambiguous(config: VaultRouterConfig, vault: VaultConfig | null) {
  if (vault && ambiguousAutomaticTarget(config, vault.id)) throw new VaultRoutingLimitError();
  return vault;
}

// Stop collecting at the first local match. Only earlier URL expressions
// can outrank it. A later blocked rule never invalidates an earlier match.
export async function automaticVault(
  config: VaultRouterConfig,
  context: ClipContext,
  evaluate: EvaluateUrls
): Promise<AutomaticVault> {
  const pending: Entry[] = [];
  let local: Match | null = null;
  let blocked = false;
  try {
    local = findMatch(config, context, pending);
  } catch (error) {
    if (!(error instanceof VaultRoutingLimitError)) throw error;
    blocked = true;
  }
  if (pending.length) {
    try {
      const index = await evaluate({
        url: context.url,
        patterns: pending.map((entry) => entry.rule.pattern.trim())
      });
      if (index !== -1) {
        const selected = Number.isInteger(index) ? pending[index] : undefined;
        const vault =
          selected &&
          config.vaults.find((v) => v.id === selected.rule.vaultId && v.enabled !== false);
        if (!vault) throw new VaultRoutingLimitError();
        return { vault: requireUnambiguous(config, vault) };
      }
    } catch {
      throw new VaultRoutingLimitError();
    }
  }
  if (blocked) throw new VaultRoutingLimitError();
  return { vault: requireUnambiguous(config, local?.vault ?? getDefaultRoutingVault(config)) };
}

export function getDefaultRoutingVault(config: VaultRouterConfig): VaultConfig | null {
  const enabledVaults = config.vaults.filter((vault) => vault.enabled !== false);
  return (
    enabledVaults.find((vault) => vault.id === config.defaultVaultId) ??
    enabledVaults.find((vault) => vault.isDefault) ??
    enabledVaults[0] ??
    null
  );
}

// '*' matches zero or more characters. Reserve both ends, then find each
// interior literal from left to right without backtracking over earlier stars.
function matchesWildcard(pattern: string, domain: string): boolean {
  const parts = pattern.split('*');
  const first = parts.shift() ?? '';
  const last = parts.pop() ?? '';
  if (!domain.startsWith(first) || !domain.endsWith(last)) return false;
  const end = domain.length - last.length;
  let cursor = first.length;
  for (const part of parts) {
    if (!part) continue;
    const found = domain.indexOf(part, cursor);
    if (found < 0) return false;
    cursor = found + part.length;
  }
  return cursor <= end;
}

function matchesDomainPattern(pattern: string, domain: string): boolean {
  if (pattern.includes('*')) return matchesWildcard(pattern, domain);
  return domain === pattern || domain.endsWith(`.${pattern}`);
}
