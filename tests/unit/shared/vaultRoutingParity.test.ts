import { describe, expect, it, vi } from 'vitest';
import * as limits from '@shared/vaultRoutingLimits';
import { automaticVault, validRoutingPattern, selectMatchingVault } from '@shared/vaultRouting';
import { DEFAULT_OPTIONS } from '@shared/config';
import {
  buildExportDestinationPreview,
  createExportDestinationMetadata,
  parseExportDestinationId
} from '@shared/exportDestination';
import { selectVaultForClip } from '../../../src/background/services/vaultRouterService';
import type { ClipContext, ClipPayload, RoutingRule, VaultConfig } from '@shared/types';
import { getTestRestUrls } from '../../fixtures/configTestHelpers';

const vault = (id: string): VaultConfig => ({
  id,
  name: id,
  vault: id,
  apiKey: 'fixture-key',
  httpsUrl: getTestRestUrls(`${id}.vault.test`).httpsUrl,
  httpUrl: ''
});

const rule = (overrides: Partial<RoutingRule> = {}): RoutingRule => ({
  id: 'domain-rule',
  vaultId: 'research',
  type: 'domain',
  pattern: 'example.com',
  priority: 10,
  enabled: true,
  ...overrides
});

function checkParity(args: {
  domain?: string;
  url?: string;
  rules?: RoutingRule[];
  vaults?: VaultConfig[];
  requestedVaultId?: string;
  expectedId: string;
}): void {
  const options = {
    ...DEFAULT_OPTIONS,
    vaultRouter: {
      defaultVaultId: 'default',
      vaults: args.vaults ?? [vault('default'), vault('research')],
      rules: args.rules ?? [rule()]
    }
  };
  const payload: ClipPayload = {
    title: 'Research log',
    markdown: 'A note about coding',
    type: 'article',
    meta: { url: args.url ?? `https://${args.domain ?? 'example.com'}/articles/42` }
  };
  const selection = args.requestedVaultId
    ? { kind: 'vault' as const, vaultId: args.requestedVaultId }
    : undefined;
  const preview = buildExportDestinationPreview({
    options,
    payload,
    ...(selection ? { selection } : {})
  });
  expect(preview.id).toBe(`vault:${args.expectedId}`);
  const directPayload = selection
    ? { ...payload, meta: { ...payload.meta, exportDestination: selection } }
    : payload;
  expect(selectVaultForClip(options, directPayload).vault?.id).toBe(args.expectedId);

  // The content destination state serializes the preview into the outgoing payload,
  // so an incorrect preview would otherwise become an explicit background override.
  const metadata = createExportDestinationMetadata(parseExportDestinationId(preview.id));
  expect(
    selectVaultForClip(options, {
      ...payload,
      meta: { ...payload.meta, exportDestination: metadata }
    }).vault?.id
  ).toBe(args.expectedId);
}

describe('vault routing preview and background parity', () => {
  it.each([
    ['example.com', 'research'],
    ['www.example.com', 'research'],
    ['notexample.com', 'default'],
    ['evil-example.com', 'default'],
    ['example.com.outside.test', 'default'],
    ['sub.example.com.outside.test', 'default'],
    ['example.company', 'default'],
    ['unrelated.test', 'default']
  ])('routes %s to %s before and after preview metadata', (domain, expectedId) => {
    checkParity({ domain, expectedId });
  });

  it.each([
    ['domain', ' NEWS.EXAMPLE.COM ; *.example.org ', 'news.example.com', 'research'],
    ['domain', '*.example.org', 'www.example.org', 'research'],
    ['domain', '*.example.org', 'deep.news.example.org', 'research'],
    ['domain', '*.example.org', 'news.example.org.outside.test', 'default'],
    ['domain', '*.example.org', 'example.org', 'default'],
    ['keyword', 'missing, Coding', 'unrelated.test', 'research'],
    ['keyword', 'log a note', 'unrelated.test', 'research'],
    ['url-pattern', 'articles/\\d+$', 'unrelated.test', 'research'],
    ['url-pattern', '  \t ', 'unrelated.test', 'default'],
    ['url-pattern', '[', 'unrelated.test', 'default']
  ] as const)('shares %s pattern %s semantics for %s', (type, pattern, domain, expectedId) => {
    checkParity({ domain, rules: [rule({ type, pattern })], expectedId });
  });

  it('keeps long URLs, slash paths and later rules eligible after the first 32', () => {
    const rules = Array.from({ length: 100 }, (_, index) =>
      rule({
        id: String(index),
        type: 'url-pattern',
        pattern: index === 99 ? '/docs/' : 'section-' + index
      })
    );
    checkParity({
      rules,
      url: 'https://example.com/docs/?q=' + 'a'.repeat(9000),
      expectedId: 'research'
    });
  });

  it.each([
    ['^https://github\\.com/.*/issues/\\d+$', 'https://github.com/user/repo/issues/42'],
    ['^https://medium\\.com/@.+/.+$', 'https://medium.com/@writer/note'],
    ['^https://www\\.youtube\\.com/watch\\?v=.+$', 'https://www.youtube.com/watch?v=sample'],
    ['^https://(?:[^/]+\\.)?github\\.com/', 'https://www.github.com/path'],
    ['(?:docs|articles)/[0-9]{1,24}$', 'https://example.com/docs/534']
  ])('retains native URL syntax for %s', (pattern, url) => {
    checkParity({ rules: [rule({ type: 'url-pattern', pattern })], url, expectedId: 'research' });
  });

  it('screens rule structure without treating escapes, classes or optional subdomains as repeats', () => {
    for (const pattern of ['[+*?]+', '\\(foo\\)\\+', '(?:news\\.)?example', 'a'.repeat(4096)]) {
      expect(validRoutingPattern('url-pattern', pattern)).toBe(true);
    }
    for (const pattern of [
      '[',
      'x'.repeat(4097),
      '(news|blog)+',
      '(path/\\d+)+',
      'v{1025}',
      '(news)/\\1'
    ]) {
      expect(validRoutingPattern('url-pattern', pattern)).toBe(false);
    }
    expect(validRoutingPattern('keyword', '(news|blog)+')).toBe(true);
    expect(validRoutingPattern('domain', 'www.*.example.org')).toBe(true);
  });

  it('rechecks edited rules and honors vault changes without caching destinations', () => {
    const url = 'https://example.org/docs/';
    const first = rule({ type: 'url-pattern', pattern: '/docs/' });
    checkParity({ rules: [first], url, expectedId: 'research' });
    first.pattern = '/news/';
    checkParity({ rules: [first], url, expectedId: 'default' });
    first.pattern = '/docs/';
    first.vaultId = 'default';
    checkParity({ rules: [first], url, expectedId: 'default' });
  });

  it('stops automatic routing on a blocked rule without choosing a lower rule or default', () => {
    const blocked = rule({
      id: 'blocked',
      type: 'url-pattern',
      pattern: 'a'.repeat(4097),
      priority: 100
    });
    const options = {
      ...DEFAULT_OPTIONS,
      vaultRouter: { vaults: [vault('default'), vault('research')], rules: [blocked, rule()] }
    };
    const payload = { markdown: 'body', meta: { url: 'https://example.com/' } };
    expect(() => selectVaultForClip(options, payload)).toThrow(
      expect.objectContaining({ failureCategory: 'validation' })
    );
    checkParity({ rules: [blocked, rule()], requestedVaultId: 'default', expectedId: 'default' });
    checkParity({ rules: [rule(), { ...blocked, priority: 1 }], expectedId: 'research' });
    checkParity({ rules: [{ ...blocked, enabled: false }, rule()], expectedId: 'research' });
  });

  it('requires a choice when a formerly duplicated ID is selected automatically', async () => {
    const vaults = [vault('default'), vault('default~legacy-duplicate-2-2'), vault('research')];
    const config = { vaults, rules: [], defaultVaultId: 'default' };
    const options = { ...DEFAULT_OPTIONS, vaultRouter: config };
    const payload = { markdown: 'note', meta: { url: 'https://example.com/' } };
    expect(buildExportDestinationPreview({ options, payload }).id).toBe('');
    expect(() => selectVaultForClip(options, payload)).toThrow(limits.VaultRoutingLimitError);
    await expect(
      automaticVault(
        config,
        {
          title: 'test',
          url: 'https://example.com',
          domain: 'example.com',
          content: 'note',
          type: 'article'
        },
        () => Promise.resolve(-1)
      )
    ).rejects.toThrow(limits.VaultRoutingLimitError);
    checkParity({ vaults, rules: [], requestedVaultId: 'default', expectedId: 'default' });
    checkParity({ vaults, rules: [rule()], expectedId: 'research' });
  });

  it('requires a token for the matching rule type and treats regex separators literally', () => {
    expect(validRoutingPattern('domain', ' ; ; ')).toBe(false);
    expect(validRoutingPattern('keyword', ' , , ')).toBe(false);
    expect(validRoutingPattern('domain', ';example.org;')).toBe(true);
    expect(validRoutingPattern('keyword', ',a,')).toBe(true);
    expect(validRoutingPattern('url-pattern', ',;')).toBe(true);
  });
  it('keeps partial and repeated domain wildcards and literal punctuation', () => {
    checkParity({
      rules: [rule({ pattern: 'rese**ch.*.org' })],
      domain: 'research.example.org',
      expectedId: 'research'
    });
    checkParity({
      rules: [rule({ pattern: 'rese*ch.*.org' })],
      domain: 'research.example.org.net',
      expectedId: 'default'
    });
  });

  it('keeps the highest priority enabled rule and ignores disabled vault targets', () => {
    checkParity({
      vaults: [vault('default'), vault('research'), { ...vault('disabled'), enabled: false }],
      rules: [
        rule({ id: 'disabled-target', vaultId: 'disabled', priority: 100 }),
        rule({ id: 'disabled-rule', vaultId: 'default', priority: 90, enabled: false }),
        rule({ id: 'lower', vaultId: 'default', priority: 1 }),
        rule()
      ],
      expectedId: 'research'
    });
  });

  it('keeps the first equal-priority match across legacy and nested rules', () => {
    const first = rule({ id: 'first', vaultId: 'default' });
    const second = rule({ id: 'second' });
    const vaults = [vault('default'), { ...vault('research'), rules: [second] }];
    const before = structuredClone({ vaults, first });
    checkParity({ vaults, rules: [first], expectedId: 'default' });
    expect({ vaults, first }).toEqual(before);
    checkParity({ vaults, rules: [{ ...first, priority: 9 }], expectedId: 'research' });
  });

  it('preserves legacy duplicate ID precedence over per-vault rules', () => {
    checkParity({
      vaults: [vault('default'), { ...vault('research'), rules: [rule()] }],
      rules: [rule({ pattern: 'other.test' })],
      expectedId: 'default'
    });
  });

  it('ignores rules declared under disabled vaults', () => {
    checkParity({
      vaults: [
        vault('default'),
        vault('research'),
        { ...vault('disabled'), enabled: false, rules: [rule()] }
      ],
      rules: [],
      expectedId: 'default'
    });
  });

  it('honors explicit enabled vault selection ahead of matching rules', () => {
    checkParity({ requestedVaultId: 'default', expectedId: 'default' });
  });

  it('keeps an explicit Downloads choice when a vault rule matches', () => {
    const preview = buildExportDestinationPreview({
      options: {
        ...DEFAULT_OPTIONS,
        vaultRouter: { vaults: [vault('research')], rules: [rule()] }
      },
      payload: { markdown: 'note', meta: { url: 'https://example.com/' } },
      selection: { kind: 'downloads' }
    });
    expect(preview.id).toBe('downloads');
    expect(createExportDestinationMetadata(parseExportDestinationId(preview.id))).toEqual({
      kind: 'downloads'
    });
  });
});

describe('automatic routing snapshots and expression isolation', () => {
  const context: ClipContext = {
    url: 'https://example.com/docs/123',
    domain: 'example.com',
    title: 'My note',
    content: 'Article',
    type: 'article'
  };
  it('keeps compiled patterns for the current plan when the rule list exceeds the shared cache', () => {
    const spy = vi.spyOn(limits, 'prepareUrlPattern');
    try {
      const rules = Array.from({ length: 300 }, (_, i) =>
        rule({ id: 'r' + i, type: 'url-pattern', pattern: '/section-' + i + '/' })
      );
      const config = { vaults: [vault('research')], rules };
      expect(selectMatchingVault(config, context)).toBeNull();
      expect(spy).toHaveBeenCalledTimes(300);
      spy.mockClear();
      expect(selectMatchingVault(structuredClone(config), context)).toBeNull();
      expect(spy).not.toHaveBeenCalled();
      const first = rules[0];
      if (!first) throw new Error('Missing first rule');
      first.pattern = '/docs/';
      expect(selectMatchingVault(config, context)?.rule.id).toBe(first.id);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
  it('reuses matching plans across cloned settings without retaining vault credentials or stale edits', () => {
    const a = rule({ id: 'a', type: 'keyword', pattern: 'article', priority: 1 });
    const b = rule({ id: 'b', vaultId: 'default', priority: 2 });
    const config = { vaults: [vault('default'), { ...vault('research'), rules: [a] }], rules: [b] };
    expect(selectMatchingVault(config, context)?.rule.id).toBe('b');
    a.priority = 3;
    expect(selectMatchingVault(config, context)?.rule.id).toBe('a');
    const next = structuredClone(config);
    const research = next.vaults[1];
    if (!research) throw new Error('missing target');
    research.apiKey = 'changed';
    expect(selectMatchingVault(next, context)?.vault.apiKey).toBe('changed');
    research.enabled = false;
    expect(selectMatchingVault(next, context)?.rule.id).toBe('b');
    a.pattern = 'other';
    expect(selectMatchingVault(config, context)?.rule.id).toBe('b');
    b.enabled = false;
    expect(selectMatchingVault(config, context)).toBeNull();
  });
  it('sends only the URL and higher priority expressions, honoring both positive and negative results', async () => {
    const config = {
      vaults: [vault('default'), vault('research')],
      rules: [
        rule({ id: 'first', type: 'url-pattern', pattern: '/docs/[0-9]+$', priority: 20 }),
        rule({ id: 'second', vaultId: 'default' }),
        rule({ id: 'third', type: 'url-pattern', pattern: '^https:', priority: 1 })
      ]
    };
    const yes = await automaticVault(config, context, (batch) => {
      expect(batch).toEqual({ url: context.url, patterns: ['/docs/[0-9]+$'] });
      return Promise.resolve(0);
    });
    expect(yes.vault?.id).toBe('research');
    expect((await automaticVault(config, context, () => Promise.resolve(-1))).vault?.id).toBe(
      'default'
    );
    await expect(
      automaticVault(config, context, () => Promise.reject(new Error('timeout')))
    ).rejects.toThrow('VAULT_ROUTING_LIMIT');
    await expect(automaticVault(config, context, () => Promise.resolve(2))).rejects.toThrow(
      'VAULT_ROUTING_LIMIT'
    );
  });
  it('allows an earlier URL match before an unreachable oversized rule', async () => {
    const config = {
      vaults: [vault('research')],
      rules: [
        rule({ id: 'first', type: 'url-pattern', pattern: '^https:', priority: 20 }),
        rule({ pattern: 'x'.repeat(4097) })
      ]
    };
    expect((await automaticVault(config, context, () => Promise.resolve(0))).vault?.id).toBe(
      'research'
    );
    await expect(automaticVault(config, context, () => Promise.resolve(-1))).rejects.toThrow(
      'VAULT_ROUTING_LIMIT'
    );
  });
});

describe('indexed keywords', () => {
  it('uses priority across overlapping suffixes, duplicate words, mixed scripts and cloned configurations', () => {
    const terms = [
      'javascript',
      'script',
      'art',
      'article',
      '论文',
      '📓',
      'News',
      'script',
      ...Array.from({ length: 40 }, (_, i) => 'term' + i)
    ];
    const rules = terms.map((pattern, i) =>
      rule({ id: 'k' + i, priority: i, type: 'keyword', pattern: pattern + ', category' + i })
    );
    const config = { vaults: [vault('research')], rules };
    for (const word of [
      'a javascript article',
      '📓论文',
      'NEWS term21',
      'art',
      'term39 category38',
      'none'
    ]) {
      const context: ClipContext = {
        url: '',
        domain: '',
        title: 'Note',
        content: word,
        type: 'article'
      };
      const expected = rules
        .slice()
        .reverse()
        .find((r) =>
          r.pattern
            .toLowerCase()
            .split(', ')
            .some((term) => word.toLowerCase().includes(term))
        );
      expect(selectMatchingVault(structuredClone(config), context)?.rule.id).toBe(expected?.id);
    }
  });
});
