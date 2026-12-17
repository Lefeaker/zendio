import type { Messages } from '@i18n';
import type { VaultRecord, RoutingRule } from '@options/stitch/types';
import { vaultChoices } from '../stitch/schema/builders/vaultChoices';

export function showDomainErrors(
  mountRoot: HTMLElement,
  entries: Array<[string, string]>,
  messages: Messages | null
) {
  const domains = entries.map(([name]) => name.trim().toLowerCase());
  mountRoot
    .querySelectorAll<HTMLInputElement>(
      '.domain-mapping-table-scroll tbody tr td:first-child input'
    )
    .forEach((field, index) => {
      const domain = domains[index];

      const error =
        domain === undefined
          ? ''
          : !domain
            ? (messages?.yamlDomainErrorDomainRequired ?? '⚠')
            : domains.indexOf(domain) !== domains.lastIndexOf(domain)
              ? (messages?.yamlDomainErrorDomainDuplicate ?? '⚠')
              : '';
      field.setCustomValidity(error);
      field.title = error;
      field.toggleAttribute('data-invalid-domain', !!error);
      if (error) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
    });
}
export function syncVaultChoices(root: HTMLElement, vaults: VaultRecord[], rules: RoutingRule[]) {
  // Patch only the selectors so typing a vault name never remounts its input.

  root
    .querySelectorAll<HTMLTableRowElement>('.routing-rules-table-scroll tbody tr')
    .forEach((row, i) => {
      const select = row.querySelectorAll('select')[1];
      const rule = rules[i];
      if (!rule || !select) return;
      select.replaceChildren(
        ...vaultChoices(vaults, rule.target).map(
          (v) => new Option(v.label, v.value, false, rule.target === v.value)
        )
      );
    });
}
