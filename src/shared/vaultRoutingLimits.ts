import type { RoutingRule } from './types/vault';

// UTF-16 lengths. Settings, imports, previews and saves share the same admission policy.
export const MAX_PATTERN = 4096;
export const MAX_URL = 65536;
const MAX_SCAN = 4 * 1024 * 1024;
const CACHE_SIZE = 128;

export class VaultRoutingLimitError extends Error {
  readonly failureCategory = 'validation';

  constructor() {
    super('VAULT_ROUTING_LIMIT');
    this.name = 'VaultRoutingLimitError';
  }
}

type UrlPattern = RegExp | 'invalid' | 'limited';
// Cache patterns only. No URLs, note text, vault objects or match results.
const compiled = new Map<string, UrlPattern>();

// Screen common costly forms before running the native matcher. This is a
// conservative structural check, not an execution timeout or a second regex engine.
function exceedsComplexity(source: string): boolean {
  const groups: number[] = [];
  let branches = 0;
  let repeats = 0;
  let variableRepeats = 0;
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      const escaped = source[++i];
      if (!inClass && escaped && /[1-9k]/.test(escaped)) return true;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') inClass = true;
    if (ch === '(') {
      if (groups.length >= 32) return true;
      groups.push(branches + repeats);
      if (source[i + 1] === '?') i++;
    }
    if (ch === '|' && ++branches > 128) return true;
    if (ch === ')') {
      const start = groups.pop();
      // Optional groups are useful for protocols and subdomains. Repeating
      // a group with alternatives or another quantifier is a different case.
      if (start !== branches + repeats && /[+*{]/.test(source[i + 1] ?? '')) return true;
    }
    if (ch === '{') {
      const range = /^\{(\d+)(?:,(\d*))?\}/.exec(source.slice(i));
      if (!range) continue;
      if (Number(range[1]) > 1024 || Number(range[2]) > 1024) return true;
      if (range[2] !== undefined) variableRepeats++;
      i += range[0].length - 1;
    } else if (ch === '+' || ch === '*') {
      variableRepeats++;
    } else if (ch !== '?') continue;
    if (++repeats > 32 || variableRepeats > 8) return true;
    if (source[i + 1] === '?') i++; // lazy quantifier
  }
  return false;
}

export function prepareUrlPattern(raw: string): UrlPattern {
  if (raw.length > MAX_PATTERN) return 'limited';
  const pattern = raw.trim();
  if (!pattern) return 'invalid';
  const cached = compiled.get(pattern);
  if (cached) return cached;
  let result: UrlPattern;
  try {
    const regex = new RegExp(pattern, 'i');
    result = exceedsComplexity(regex.source) ? 'limited' : regex;
  } catch {
    result = 'invalid';
  }
  if (compiled.size >= CACHE_SIZE) {
    const oldest = compiled.keys().next();
    if (!oldest.done) compiled.delete(oldest.value);
  }
  compiled.set(pattern, result);
  return result;
}

export function routingTerms(type: RoutingRule['type'], pattern: string) {
  return pattern
    .split(type === 'keyword' ? ',' : ';')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

export function validRoutingPattern(type: RoutingRule['type'], pattern: string): boolean {
  if (pattern.length > MAX_PATTERN || !pattern.trim()) return false;
  return type === 'url-pattern'
    ? prepareUrlPattern(pattern) instanceof RegExp
    : routingTerms(type, pattern).length > 0;
}

export class RoutingBudget {
  private remaining = MAX_SCAN;

  charge(units: number): void {
    this.remaining -= units;
    if (this.remaining < 0) throw new VaultRoutingLimitError();
  }

  checkRule(pattern: string): void {
    if (pattern.length > MAX_PATTERN) throw new VaultRoutingLimitError();
    this.charge(pattern.length + 1);
  }
}
