import type { VaultRecord } from '@options/stitch/types';
export function vaultChoices(vaults: VaultRecord[], target: string) {
  const choices = vaults.map((v) => ({
    value: v.id ?? v.name,
    label: vaults.some((other) => other !== v && other.name === v.name)
      ? v.name + ' (' + (v.id ?? v.name) + ')'
      : v.name
  }));
  if (target && !choices.some((v) => v.value === target))
    choices.push({ value: target, label: '⚠ ' + target });
  return choices;
}
