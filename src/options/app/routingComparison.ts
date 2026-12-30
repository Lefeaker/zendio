import type { Messages } from '@i18n';
import type {
  PlainStructuredObject as Item,
  PlainStructuredValue as Value
} from '@shared/config/losslessObjectBoundaryTypes';
import { copyIdentity, record } from '@shared/config/routingCopies';
import { routingRows } from '@shared/config/routingSelection';
import { decodeStoredOptions } from '@shared/config/storedOptionsCodec';
import { hasVaultWriteTarget, resolveVaultRestOptions } from '@shared/vaultConnection';
import {
  composeDeviceLocalVaultBindings,
  normalizeDeviceLocalVaultBindingSnapshot
} from '@shared/config/deviceLocalVaultBindingProjection';
import { activePositions } from '@shared/config/routingOrder';
import { ambiguousAutomaticTarget } from '@shared/config/vaultRouterIdentity';
import { getDefaultRoutingVault } from '@shared/vaultRouting';

function letter(n: number): string {
  return (n >= 26 ? letter(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26));
}

function collectPrivate(value: Value, secrets: Set<string>) {
  if (Array.isArray(value)) value.forEach((v) => collectPrivate(v, secrets));
  else if (record(value))
    for (const [field, v] of Object.entries(value)) {
      if (
        typeof v === 'string' &&
        /key|token|password|authorization|folder|secret|url/i.test(field) &&
        v.trim()
      )
        secrets.add(v.trim());
      else if (typeof v === 'object') collectPrivate(v, secrets);
    }
}

// These labels are local to one comparison. A reusable ID alone cannot identify
// a destination. No credential, identity digest or grant enters the DOM.
export class RoutingComparison {
  private readonly secrets = new Set<string>();
  private readonly labels = new Map<string, string>();
  constructor(
    readonly m: Messages,
    sources: Item[],
    private readonly device: { bindings: Item | undefined; review: boolean } = {
      bindings: undefined,
      review: false
    }
  ) {
    for (const source of sources) collectPrivate(source, this.secrets);
  }
  safe(text: string) {
    if (
      /@|%40|:\/\/|[?&=]|bearer\s|password|token|api[-_ ]?key|[\u202a-\u202e\u2066-\u2069]/iu.test(
        text
      )
    )
      return '•••';
    for (const secret of this.secrets) if (text.includes(secret)) return '•••';
    return text;
  }
  describe(source: Item) {
    const m = this.m;
    const runtime = composeDeviceLocalVaultBindings(
      decodeStoredOptions(source).runtime,
      normalizeDeviceLocalVaultBindingSnapshot(this.device.bindings)
    );
    if (this.device.review) runtime.localFolderReview = true;
    const router = runtime.vaultRouter;
    const rows = routingRows(source);
    const labels = new Map<string, string>();
    const methods = new Map<string, string[]>();
    const method = (target: string, rest: typeof runtime.rest) => {
      const name = !hasVaultWriteTarget(rest)
        ? m.routingDownload
        : rest.localFolderId
          ? m.connectionChannelLocalFolderLabel
          : m.connectionChannelRestLabel;
      methods.set(name, [...(methods.get(name) ?? []), target]);
    };
    const vaults = (router?.vaults ?? []).map((v) => {
      const identity = copyIdentity([v.id, v.name, v.vault, v.httpsUrl, v.httpUrl, v.apiKey]);
      const label = this.labels.get(identity) ?? letter(this.labels.size);
      this.labels.set(identity, label);
      labels.set(v.id, label);
      if (router && v.enabled !== false) {
        if (ambiguousAutomaticTarget(router, v.id))
          methods.set(m.errorOptionsVaultConfigInvalid, [
            ...(methods.get(m.errorOptionsVaultConfigInvalid) ?? []),
            label
          ]);
        else method(label, resolveVaultRestOptions(v));
      }
      return {
        label,
        enabled: v.enabled !== false,
        name: () => this.safe(v.name) + ' / ' + this.safe(v.vault)
      };
    });
    const main = router && getDefaultRoutingVault(router);
    const fallback = main ? (labels.get(main.id) ?? '—') : m.apiConfigTitle;
    if (!main) method(fallback, runtime.rest);
    const channels = runtime.localFolderReview
      ? m.folderReview
      : Array.from(methods, ([name, targets]) => targets.join(', ') + ' · ' + name).join(' / ');
    const enabledPositions = activePositions(source);
    let position = 0;
    const counts = new Map<string, number>();
    const rules = rows.flatMap((row, owner) =>
      Array.isArray(row.rules)
        ? row.rules.filter(record).map((rule) => {
            const pattern = typeof rule.pattern === 'string' ? rule.pattern : '';
            const base = copyIdentity([rule.id, rule.type, pattern]);
            const occurrence = counts.get(base) ?? 0;
            counts.set(base, occurrence + 1);
            const target = labels.get(String(rule.vaultId)) ?? '—';
            const enabled = enabledPositions.has(position++);
            const type =
              rule.type === 'keyword'
                ? m.ruleTypeKeyword
                : rule.type === 'domain'
                  ? m.ruleTypeDomain
                  : m.ruleTypeUrlPattern;
            const priority = typeof rule.priority === 'number' ? rule.priority : 0;
            return {
              identity: base + occurrence,
              owner,
              originalEnabled: rule.enabled === true,
              kind:
                rule.type === 'domain' || rule.type === 'keyword' || rule.type === 'url-pattern'
                  ? rule.type
                  : null,
              target,
              enabled,
              priority,
              type,
              detail: () => this.safe(pattern),
              status: [type, m.rulePriorityLabel + ' ' + priority, enabled ? '✓' : '⏸'].join(' · ')
            };
          })
        : []
    );
    const distribution = vaults.map(
      (v) =>
        v.label +
        (v.enabled ? '' : ' ⏸') +
        ' × ' +
        rules.filter((r) => r.target === v.label && r.enabled).length
    );
    const theme =
      source.interfaceTheme === 'dark'
        ? m.schemaOverviewThemeDarkOption
        : source.interfaceTheme === 'light'
          ? m.schemaOverviewThemeLightOption
          : m.schemaOverviewThemeSystemOption;
    const summary = [
      m.routingSummaryDefaultVault + ' ' + fallback,
      m.routingSummaryRules + ' ' + rules.length,
      theme
    ].join(' · ');
    return {
      rules,
      vaults,
      fallback,
      summary,
      channels,
      distribution: m.routingSummaryEnabledRules + ' · ' + distribution.join(' · ')
    };
  }
}

export type Description = ReturnType<RoutingComparison['describe']>;
export function changes(before: Description, after: Description, m: Messages) {
  const result: string[] = [];
  if (before.fallback !== after.fallback)
    result.push(m.routingSummaryDefaultVault + ' ' + before.fallback + ' → ' + after.fallback);
  const previous = new Map(before.rules.map((r, i) => [r.identity, { r, i }]));
  after.rules.forEach((rule, i) => {
    const prior = previous.get(rule.identity);
    const prefix = '#' + (i + 1) + ' · ';
    if (!prior) {
      result.push(prefix + '+ ' + rule.target + ' · ' + rule.status);
      return;
    }
    previous.delete(rule.identity);
    const differences = [];
    if (prior.r.target !== rule.target) differences.push(prior.r.target + ' → ' + rule.target);
    if (prior.r.owner !== rule.owner && prior.r.target === rule.target)
      differences.push('[' + prior.r.owner + '] → [' + rule.owner + ']');
    if (prior.i !== i) differences.push('#' + (prior.i + 1) + ' → #' + (i + 1));
    if (prior.r.status !== rule.status) differences.push(prior.r.status + ' → ' + rule.status);
    if (differences.length) result.push(prefix + differences.join(' · '));
  });
  for (const { i, r } of previous.values())
    result.push('#' + (i + 1) + ' · − ' + r.target + ' · ' + r.status);
  return result;
}

export function showDetails(root: HTMLElement, view: Description, m: Messages) {
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = m.routingShow;
  details.append(summary);
  details.ontoggle = () => {
    details.replaceChildren(summary);
    if (!details.open) return;
    const lines = [
      ...view.vaults.map((v) => v.label + ' · ' + v.name()),
      ...view.rules.map(
        (r, i) => '#' + (i + 1) + ' → ' + r.target + ' · ' + r.status + ' · ' + r.detail()
      )
    ];
    const text = document.createElement('div');
    text.className = 'routing-lines';
    text.textContent = lines.join('\n');
    details.append(text);
  };
  root.append(details);
}

export function exportRules(view: Description) {
  const rules = view.rules.map((r, i) => ({
    position: i + 1,
    target: r.target,
    priority: r.priority,
    owner: r.owner,
    enabled: r.originalEnabled,
    type: r.kind,
    pattern: r.detail()
  }));
  const blob = new Blob([JSON.stringify({ rules }, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.download = 'zendio-rules.json';
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
