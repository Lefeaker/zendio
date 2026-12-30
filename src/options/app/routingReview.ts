import type { Messages } from '@i18n';
import type { StorageService } from '@platform/interfaces/storage';
import type { IOptionsRepository } from '@shared/repositories';
import type { PlainStructuredObject as Item } from '@shared/config/losslessObjectBoundaryTypes';
import {
  copyIdentity,
  copyKeys,
  copySnapshot,
  versions,
  readableRouting,
  readRoutingReview,
  record,
  reviewIdentity,
  REVIEWED_ROUTING_KEY,
  RECOVERY_KEY,
  ROUTING_CONFLICT_KEY,
  type CopyKey,
  type RoutingChoice
} from '@shared/config/routingCopies';
import { fitsPortableOptions, pagedRouter, SYNC_ITEM_BYTES } from '@shared/config/routingStorage';
import { OptionsMutationError } from '@shared/types/optionsMutationMessages';

import { portableBackup } from '@shared/config/routingSelection';
import { RoutingComparison, changes, showDetails, exportRules } from './routingComparison';
import { add, button, pickRules, consequences } from './routingPicker';

function differences(current: Item, backup: Item, m: Messages) {
  const labels: Record<string, string> = {
    interfaceTheme: m.schemaOverviewThemeRowTitle,
    vaultRouter: m.routingRulesTitle,
    rest: m.apiConfigTitle,
    templates: m.templateConfigTitle,
    domainMappings: m.domainMappingTitle,
    classifier: m.classifierConfigTitle
  };
  const changed = new Set<string>();
  for (const k of new Set([...Object.keys(current), ...Object.keys(backup)]))
    if (copyIdentity(current[k]) !== copyIdentity(backup[k]))
      changed.add(
        Object.prototype.hasOwnProperty.call(labels, k)
          ? (labels[k] ?? m.settingsTitle)
          : m.settingsTitle
      );
  if (
    record(current.vaultRouter) &&
    record(backup.vaultRouter) &&
    copyIdentity(current.vaultRouter.vaults) !== copyIdentity(backup.vaultRouter.vaults)
  )
    changed.add(m.routingSummaryVaults);
  function targets(value: Item) {
    const router = value.vaultRouter;
    const vaults = record(router) && Array.isArray(router.vaults) ? router.vaults : [];
    return [value.rest, ...vaults].filter(record);
  }
  for (const field of ['apiKey', 'httpUrl', 'httpsUrl', 'vault']) {
    const values = (value: Item) => copyIdentity(targets(value).map((row) => row[field] ?? ''));
    if (values(current) !== values(backup))
      changed.add(
        field === 'apiKey' ? m.apiKeyLabel : field === 'vault' ? m.vaultNameLabel : m.apiConfigTitle
      );
  }
  return changed.size
    ? m.routingDifferences + ' · ' + [...changed].join(' / ')
    : m.aiConfigNoChanges;
}

export async function showRoutingReview(
  storage: StorageService,
  repository: IOptionsRepository,
  m: Messages,
  manual = false
) {
  if (!repository.resolveRouting) return;
  const view = await readRoutingReview(storage);
  const legacy = pagedRouter(view.current.options);
  if (!manual && !legacy && !copyKeys.some((k) => view.copies[k])) return;
  const reviewed =
    (await storage.local.get(REVIEWED_ROUTING_KEY)) === reviewIdentity(view.current, view.copies);
  if (reviewed && !manual) return;
  const initial = await readableRouting(view.current);
  if (!initial) return;
  const current: Item = initial;
  const backups = await Promise.all(
    copyKeys.flatMap((key) => {
      const copies = versions(view.copies[key]);
      return copies.map(async (copy, index) => ({
        key,
        index,
        total: copies.length,
        source: await readableRouting(copySnapshot(copy, key))
      }));
    })
  );
  const sources = [current, ...backups.flatMap((b) => (b.source ? [b.source] : []))];
  const model = new RoutingComparison(m, sources, view.device);
  const before = model.describe(current);
  const dialog = document.createElement('dialog');
  dialog.className = 'routing-review';
  dialog.setAttribute('aria-label', m.configTransferTitle);
  dialog.onclose = () => dialog.remove();
  const close = () => dialog.close();
  async function commit(
    key: CopyKey,
    index: number,
    action: RoutingChoice['action'],
    detail: string,
    positions?: number[]
  ) {
    if (!dialog.open || !repository.resolveRouting || !window.confirm(detail)) return;
    dialog.querySelectorAll('button,input').forEach((b) => b.setAttribute('disabled', ''));
    dialog.oncancel = (event) => event.preventDefault();
    try {
      await repository.resolveRouting({
        kind: 'routingReview',
        expected: view.expected,
        key,
        index,
        action,
        ...(positions && { positions })
      });
      if (action === 'retain') close();
      else if (action === 'delete') {
        close();
        await showRoutingReview(storage, repository, m, true);
      } else location.reload();
    } catch (error) {
      const code = error instanceof OptionsMutationError ? error.code : '';
      const alert = add(
        dialog,
        'p',
        code === 'EXTERNAL_SYNC_CONFLICT'
          ? m.aiConfigConflict
          : code === 'OPTIONS_QUOTA_EXCEEDED'
            ? m.routingLegacy
            : m.aiConfigSaveFailed
      );
      alert.setAttribute('role', 'alert');
      dialog.oncancel = null;
      button(dialog, m.reloadButton, 'reload', () => location.reload()).focus();
      button(dialog, m.cancelButton, 'cancel', close);
    }
  }

  function section(
    source: Item | null,
    key: CopyKey,
    index: number,
    title: string,
    isCurrent = false
  ) {
    const box = add(dialog, 'section');
    add(box, 'h3', title).tabIndex = -1;
    function action(label: string, id: string, handler: () => void | Promise<void>) {
      const node = button(box, label, id, handler);
      node.dataset.copy = key;
      node.dataset.index = String(index);
    }
    let detail = title;
    if (source) {
      let clean: Item | null = null;
      try {
        clean = portableBackup(source);
      } catch {
        /* A corrupt source may still be inspected or removed. */
      }
      const original = model.describe(source);
      const preview = clean ? model.describe(clean) : original;
      detail += '\n' + preview.summary;
      add(box, 'p', preview.summary);
      add(box, 'p', preview.distribution);
      add(box, 'p', preview.channels);
      if (!isCurrent) {
        const lines = changes(before, original, m);
        detail += '\n' + lines.slice(0, 6).join('\n');
        add(box, 'p', differences(current, source, m));
        if (lines.length) add(box, 'div', lines.join('\n')).className = 'routing-lines';
      }
      showDetails(box, original, m);
      if (original.rules.length) action(m.routingExport, 'export', () => exportRules(original));
      const migrate = isCurrent ? 'migrate' : 'restore';
      const label = isCurrent ? m.routingMigrate : m.routingRestore;
      if (!clean) add(box, 'p', m.errorOptionsVaultConfigInvalid);
      else if (isCurrent ? legacy : copyIdentity(current) !== copyIdentity(source)) {
        if (fitsPortableOptions(clean, SYNC_ITEM_BYTES))
          action(label, migrate, () =>
            commit(
              key,
              index,
              migrate,
              [label, title, consequences(model, before, preview)].join('\n')
            )
          );
        else {
          add(box, 'p', m.routingLegacy);
          if (original.rules.length)
            action(m.routingPick, 'select', () =>
              pickRules(
                dialog,
                title,
                model,
                before,
                source,
                (positions, summary) =>
                  commit(key, index, migrate, [title, label, summary].join('\n'), positions),
                render
              )
            );
        }
      }
    } else add(box, 'p', m.errorOptionsVaultConfigInvalid);
    if (reviewed && !isCurrent)
      action(m.routingDelete, 'delete', () =>
        commit(key, index, 'delete', detail + '\n' + m.routingDelete)
      );
  }

  function render() {
    dialog.replaceChildren();
    add(dialog, 'h2', m.configTransferTitle);
    if (!reviewed && view.copies[ROUTING_CONFLICT_KEY]) add(dialog, 'p', m.routingCollision);
    section(current, RECOVERY_KEY, 0, m.routingCurrent, true);
    for (const { source, key, index, total } of backups) {
      const title =
        m.routingBackup +
        (key === ROUTING_CONFLICT_KEY ? ' · ⇄' : '') +
        ' (' +
        (index + 1) +
        '/' +
        total +
        ')';
      section(source, key, index, title);
    }
    const footer = add(dialog, 'footer');
    const keep = [m.routingKeep, before.summary, before.channels].join('\n');
    if (!reviewed && (backups.length || legacy))
      button(footer, m.routingKeep, 'retain', () => commit(RECOVERY_KEY, 0, 'retain', keep));
    const later = button(footer, reviewed ? m.cancelButton : m.routingLater, 'later', close);
    later.autofocus = true;
    dialog.scrollTop = 0;
    if (dialog.open) dialog.querySelector('h3')?.focus();
  }
  render();
  document.body.append(dialog);
  dialog.showModal();
  dialog.scrollTop = 0;
  return () => dialog.remove();
}
