import { describe, it, expect } from 'vitest';
import { getMessagesForLanguage } from '@i18n';
import { RoutingComparison } from '@options/app/routingComparison';
import { consequences } from '@options/app/routingPicker';
import { decodeStoredOptions } from '@shared/config/storedOptionsCodec';
import { selectedRouting, RoutingOrderConflict } from '@shared/config/routingOrder';
import { portableBackup } from '@shared/config/routingSelection';
import { vaultTargetDigest } from '@shared/config/deviceLocalVaultTargets';
import { selectMatchingVault } from '@shared/vaultRouting';
import type { PlainStructuredObject as Item } from '@shared/config/losslessObjectBoundaryTypes';

function rule(id: string, vaultId: string, pattern: string, priority = 70) {
  return { id, vaultId, pattern, priority, enabled: true, type: 'domain', description: 'original' };
}
function vault(id: string, rules: ReturnType<typeof rule>[] = []) {
  return {
    id,
    name: id,
    vault: id,
    apiKey: 'fixture-secret',
    httpUrl: 'http://localhost',
    httpsUrl: '',
    rules
  };
}
function source(duplicate = true) {
  const blocker = rule('k99', 'b', 'unrelated.test', 99);
  return {
    vaultRouter: {
      defaultVaultId: 'a',
      rules: [rule('k0', 'b', 'example.test'), blocker],
      vaults: [
        vault('a', [rule('other', 'a', '*.test')]),
        vault('b', duplicate ? [{ ...blocker, enabled: false }] : [])
      ]
    }
  };
}
function winner(value: Item, domain = 'example.test') {
  const router = decodeStoredOptions(value).runtime.vaultRouter;
  if (!router) throw Error('missing router');
  return selectMatchingVault(router, {
    domain,
    url: 'https://' + domain,
    title: '',
    content: '',
    type: 'article'
  })?.vault.id;
}
describe('reviewed routing choices', () => {
  it.each([true, false])(
    'retains the effective winner through codec and unrelated edits, collision %s',
    (duplicate) => {
      const input = source(duplicate);
      const expected = duplicate ? 'b' : 'a';
      expect(winner(input)).toBe(expected);
      const selected = selectedRouting(input, [0, 2]);
      expect(selected.adjustments).toEqual(duplicate ? [{ position: 0, from: 70, to: 71 }] : []);
      expect(winner(selected.value)).toBe(expected);
      const reloaded = portableBackup({ ...selected.value, interfaceTheme: 'dark' });
      expect(winner(reloaded)).toBe(expected);
      expect(winner(reloaded, 'another.test')).toBe('a');
      expect(JSON.stringify(reloaded).match(/"description":"original"/g)).toHaveLength(2);
      expect(input).toEqual(source(duplicate));
    }
  );
  it('keeps colliding occurrences and priorities untouched when folding remains blocked', () => {
    const saved = selectedRouting(source(), [0, 1, 2, 3]);
    expect(saved.adjustments).toEqual([]);
    expect(winner(saved.value)).toBe('b');
  });
  it('uses the lower gap and rejects a tie without room between neighboring priorities', () => {
    const input = source();
    input.vaultRouter.rules.push(
      rule('higher', 'a', 'high.test', 71),
      rule('lower', 'a', 'low.test', 69)
    );
    expect(selectedRouting(input, [0, 2, 4]).adjustments).toEqual([
      { position: 4, from: 70, to: 69 }
    ]);
    expect(() => selectedRouting(input, [0, 2, 3, 4])).toThrow(RoutingOrderConflict);
  });
  it('does not swap the first occurrence of an ID across enabled vaults', () => {
    const input = source();
    input.vaultRouter.vaults[0]?.rules.push(rule('k0', 'a', 'second.test'));
    expect(() => selectedRouting(input, [0, 2, 3])).toThrow(RoutingOrderConflict);
  });
  it('keeps download warnings outside the six-line diff even for unchanged labels', async () => {
    const m = await getMessagesForLanguage('zh-CN');
    const rows = [vault('a'), vault('b')];
    const last = rows[1];
    if (!last) throw Error('missing vault');
    last.apiKey = '';
    const current = { vaultRouter: { vaults: rows } };
    const next = structuredClone(current);
    next.vaultRouter.vaults[1]?.rules.push(
      ...Array.from({ length: 8 }, (_, i) => rule('r' + i, 'b', 'test' + i))
    );
    const model = new RoutingComparison(m, [current, next]);
    const preview = model.describe(next);
    expect(preview.channels).toContain('B · ' + m.routingDownload);
    const confirm = consequences(model, model.describe(current), preview);
    expect(confirm).toContain('…');
    expect(confirm).toContain('B · ' + m.routingDownload);
    expect(confirm).not.toMatch(/fixture-secret|localhost|test7/);
  });
  it('distinguishes retained folder, stale grants and download without exposing credentials', async () => {
    const m = await getMessagesForLanguage('zh-CN');
    const a = { ...vault('a'), apiKey: '' };
    const current = { vaultRouter: { vaults: [a] } };
    const folderId = 'private-id';
    const targetDigest = vaultTargetDigest(decodeStoredOptions(current).runtime, 'a', folderId);
    if (!targetDigest) throw Error('missing digest');
    const bindings = {
      version: 1,
      bindings: { a: { targetDigest, folderId, folderName: 'private-name' } }
    };
    const model = new RoutingComparison(m, [current], { bindings, review: false });
    const local = model.describe(current);
    expect(local.channels).toContain(m.connectionChannelLocalFolderLabel);
    expect(local.channels).not.toContain(m.routingDownload);
    expect(JSON.stringify(local)).not.toMatch(/private-|targetDigest/);
    expect(model.describe({ vaultRouter: { vaults: [vault('a')] } }).channels).toBe(m.folderReview);
    expect(new RoutingComparison(m, [current]).describe(current).channels).toContain(
      m.routingDownload
    );
  });
});
