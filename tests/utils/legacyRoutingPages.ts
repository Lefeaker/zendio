import type { VaultRouterConfig } from '../../src/shared/types';

// Recreate the experimental format for compatibility tests. Only verified rollback can replay this format.
export async function legacyRoutingPages(router: VaultRouterConfig) {
  const { rules, vaults, ...rest } = router;
  const groups = [rules ?? null, ...vaults.map((vault) => vault.rules ?? null)];
  const ids = vaults.map((vault) => vault.id);
  const data = new TextEncoder().encode(JSON.stringify({ ids, groups }));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const digest = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const count = Math.ceil(data.length / 5760);
  const pages = Object.fromEntries(
    Array.from({ length: count }, (_, index) => {
      const part = btoa(String.fromCharCode(...data.subarray(index * 5760, (index + 1) * 5760)));
      let checksum = 0x811c9dc5;
      for (let i = 0; i < part.length; i++)
        checksum = Math.imul(checksum ^ part.charCodeAt(i), 0x01000193);
      return [
        'zendio.vaultRules.v1.' + index,
        { generation: digest, index, part, checksum: checksum >>> 0 }
      ];
    })
  );
  return {
    vaultRouter: {
      ...rest,
      vaults: vaults.map((vault) => {
        const row = { ...vault };
        delete row.rules;
        return row;
      }),
      __zendioVaultRulesV1: { count, digest }
    },
    pages
  };
}
