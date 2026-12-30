import type { PlainStructuredObject as Item } from '@shared/config/losslessObjectBoundaryTypes';
import { selectedRouting, RoutingOrderConflict } from '@shared/config/routingOrder';
import { optionsEnvelopeBytes, SYNC_ITEM_BYTES } from '@shared/config/routingStorage';
import { changes, type Description, type RoutingComparison } from './routingComparison';

export function add<K extends keyof HTMLElementTagNameMap>(root: HTMLElement, tag: K, text = '') {
  const child = document.createElement(tag);
  child.textContent = text;
  root.append(child);
  return child;
}
export function button(
  root: HTMLElement,
  text: string,
  action: string,
  run: () => void | Promise<void>
) {
  const b = add(root, 'button', text);
  b.type = 'button';
  b.className = 'btn';
  b.dataset.action = action;
  b.onclick = () => {
    void run();
  };
  return b;
}

export function consequences(model: RoutingComparison, current: Description, result: Description) {
  const m = model.m;
  const differences = changes(current, result, m);
  return [
    m.routingNotice,
    m.routingRisk,
    result.summary,
    result.channels,
    result.distribution,
    ...differences.slice(0, 6),
    differences.length > 6 ? '…' : ''
  ]
    .filter(Boolean)
    .join('\n');
}

export function pickRules(
  root: HTMLElement,
  title: string,
  model: RoutingComparison,
  current: Description,
  source: Item,
  apply: (positions: number[], summary: string) => Promise<void>,
  cancel: () => void
) {
  const m = model.m;
  const view = model.describe(source);
  root.replaceChildren();
  add(root, 'h2', m.routingPick);
  add(root, 'p', title);
  const reveal = add(root, 'label');
  const show = add(reveal, 'input');
  show.type = 'checkbox';
  reveal.append(m.routingShow);
  const list = add(root, 'div');
  list.className = 'routing-list';
  const report = add(root, 'div');
  report.setAttribute('role', 'status');
  const count = add(report, 'strong');
  const meter = add(report, 'progress');
  meter.max = SYNC_ITEM_BYTES;
  const warning = add(report, 'p');
  const result = add(report, 'p');
  const delta = add(root, 'details');
  add(delta, 'summary', m.routingDifferences);
  const diff = add(delta, 'div');
  diff.className = 'routing-lines';
  const controls = add(root, 'footer');
  const checks: HTMLInputElement[] = [];
  const labels: Array<() => void> = [];
  const groups = new Map<string, number[]>();
  view.rules.forEach((rule, i) => {
    const group = groups.get(rule.target) ?? [];
    group.push(i);
    groups.set(rule.target, group);
  });
  function positions() {
    return checks.flatMap((check, i) => (check.checked ? [i] : []));
  }
  let summary = '';
  let reviewed: number[] = [];
  const submit = button(controls, m.saveButton, 'apply', () => {
    if (positions().join() !== reviewed.join()) return update();
    return apply(reviewed, summary);
  });
  button(controls, m.cancelButton, 'cancel', cancel);
  function update() {
    const selected = positions();
    const removed = checks.length - selected.length;
    submit.disabled = true;
    summary = '';
    diff.textContent = '';
    result.textContent = '';
    count.textContent =
      m.routingSelected +
      ' ' +
      selected.length +
      ' / ' +
      checks.length +
      ' · ' +
      m.routingUnselected.replace('{count}', String(removed));
    try {
      const subset = selected.length ? selectedRouting(source, selected) : null;
      if (!subset) {
        warning.textContent = m.routingPick;
        meter.value = 0;
        return;
      }
      const { value, adjustments } = subset;
      const order = adjustments.length
        ? m.routingOrder +
          ' ' +
          adjustments
            .map((a) => '#' + (a.position + 1) + ' (' + a.from + ' → ' + a.to + ')')
            .join(', ')
        : '';
      const bytes = optionsEnvelopeBytes(value);
      meter.value = bytes;
      count.textContent += ' · ' + bytes + ' / ' + SYNC_ITEM_BYTES + ' B';
      const next = model.describe(value);
      const differences = changes(current, next, m);
      diff.textContent = differences.join('\n');
      delta.hidden = !differences.length;
      result.textContent = [order, next.summary, next.channels, next.distribution]
        .filter(Boolean)
        .join(' · ');
      warning.textContent = bytes > SYNC_ITEM_BYTES ? m.routingLegacy : m.routingRisk;
      summary = [count.textContent, order, consequences(model, current, next)]
        .filter(Boolean)
        .join('\n');
      reviewed = selected;
      submit.disabled = bytes > SYNC_ITEM_BYTES;
    } catch (error) {
      meter.value = 0;
      warning.textContent =
        error instanceof RoutingOrderConflict
          ? m.routingOrderConflict + ' ' + error.positions.map((n) => '#' + (n + 1)).join(', ')
          : m.errorOptionsVaultConfigInvalid;
    }
  }
  function batch(container: HTMLElement, indices: number[]) {
    for (const checked of [true, false])
      button(container, checked ? m.routingAll : m.routingNone, checked ? 'all' : 'none', () => {
        for (const i of indices) {
          const check = checks[i];
          if (check) check.checked = checked;
        }
        update();
      });
  }
  batch(
    list,
    view.rules.map((_, i) => i)
  );
  for (const [target, indices] of groups) {
    const group = add(list, 'fieldset');
    const legend = add(group, 'legend');
    const vault = view.vaults.find((v) => v.label === target);
    labels.push(() => {
      legend.textContent =
        target + ' · ' + indices.length + (show.checked && vault ? ' · ' + vault.name() : '');
    });
    if (groups.size > 1) batch(group, indices);
    for (const i of indices) {
      const rule = view.rules[i];
      if (!rule) continue;
      const row = add(group, 'label');
      const check = add(row, 'input');
      check.type = 'checkbox';
      check.checked = true;
      check.dataset.position = String(i);
      checks[i] = check;
      check.onchange = update;
      const label = add(row, 'span');
      labels.push(() => {
        label.textContent =
          '#' +
          (i + 1) +
          ' → ' +
          target +
          ' · ' +
          rule.status +
          (show.checked ? ' · ' + rule.detail() : '');
      });
    }
  }
  show.onchange = () => labels.forEach((render) => render());
  labels.forEach((render) => render());
  update();
  root.scrollTop = 0;
  show.focus();
}
