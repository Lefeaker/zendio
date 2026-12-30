import { retainVaultAuthorizations } from '@shared/config/deviceLocalVaultTargets';
import { decodeRecoveryBindings } from '@shared/config/deviceLocalVaultRecoverySchema';
import { describe, expect, it } from 'vitest';
import {
  captureDeviceLocalVaultBindings,
  composeDeviceLocalVaultBindings,
  normalizeDeviceLocalVaultBindingSnapshot,
  reconcileDeviceLocalVaultBindings,
  scrubDeviceLocalVaultBindings
} from '../../../src/shared/config/deviceLocalVaultBindings';
import { DEFAULT_OPTIONS } from '../../../src/shared/config/defaultOptions';
import type { CompleteOptions } from '../../../src/shared/types/options';

describe('device-local vault bindings', () => {
  it('scrubs REST and routed vault bindings without dropping opaque portable bytes', () => {
    expect(
      scrubDeviceLocalVaultBindings({
        rest: {
          vault: 'Primary',
          localFolderId: 'folder-primary',
          localFolderName: 'Primary Folder'
        },
        vaultRouter: {
          defaultVaultId: 'primary',
          vaults: [
            {
              id: 'primary',
              name: 'Primary',
              vault: 'Primary',
              httpsUrl: '',
              httpUrl: '',
              apiKey: '',
              localFolderId: 'folder-primary',
              localFolderName: 'Primary Folder'
            }
          ]
        },
        opaqueRoot: { keep: ['exact', 1] }
      })
    ).toEqual({
      rest: { vault: 'Primary' },
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      },
      opaqueRoot: { keep: ['exact', 1] }
    });
  });

  it('keeps normalized local bindings authoritative and composes only configured stable ids', () => {
    const options: CompleteOptions = {
      ...structuredClone(DEFAULT_OPTIONS),
      rest: { ...DEFAULT_OPTIONS.rest, vault: 'Primary', apiKey: '', httpsUrl: '', httpUrl: '' },
      vaultRouter: {
        defaultVaultId: 'primary',
        vaults: [
          {
            id: 'primary',
            name: 'Primary',
            vault: 'Primary',
            httpsUrl: '',
            httpUrl: '',
            apiKey: '',
            localFolderId: 'foreign-sync-id',
            localFolderName: 'Foreign Sync Name'
          }
        ]
      }
    };
    const selected = structuredClone(options);
    if (!selected.vaultRouter) throw new Error('Missing vault');
    selected.vaultRouter.vaults[0].localFolderId = 'folder-local';
    selected.vaultRouter.vaults[0].localFolderName = 'Local Folder';
    const approved = captureDeviceLocalVaultBindings(selected, 'vaultRouter');
    const snapshot = normalizeDeviceLocalVaultBindingSnapshot({
      version: 1,
      bindings: {
        primary: approved.bindings.primary,
        removed: { folderId: 'folder-removed', folderName: 'Removed Folder' },
        invalid: { folderId: '', folderName: 'Invalid' }
      }
    });

    const reconciled = reconcileDeviceLocalVaultBindings(options, snapshot);
    const composed = composeDeviceLocalVaultBindings(options, reconciled);

    expect(reconciled.bindings).toEqual({
      primary: approved.bindings.primary
    });
    expect(composed.rest).toMatchObject({
      localFolderId: 'folder-local',
      localFolderName: 'Local Folder'
    });
    expect(composed.vaultRouter?.vaults[0]).toMatchObject({
      localFolderId: 'folder-local',
      localFolderName: 'Local Folder'
    });
  });

  it('F04 keeps ambiguous legacy folders inactive on both rows', () => {
    const options: CompleteOptions = {
      ...structuredClone(DEFAULT_OPTIONS),
      vaultRouter: {
        defaultVaultId: 'duplicate',
        vaults: [
          {
            id: 'duplicate',
            name: 'Canonical',
            vault: 'Canonical',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          },
          {
            id: 'duplicate',
            name: 'Requires reauthorization',
            vault: 'Duplicate',
            httpsUrl: '',
            httpUrl: '',
            apiKey: ''
          }
        ]
      }
    };
    const composed = composeDeviceLocalVaultBindings(options, {
      version: 1,
      bindings: {
        duplicate: { folderId: 'folder-canonical', folderName: 'Canonical Folder' }
      }
    });

    expect(composed.vaultRouter?.vaults[0]).not.toHaveProperty('localFolderId');
    expect(composed.rest).not.toHaveProperty('localFolderId');
    expect(composed.vaultRouter?.vaults[1]).not.toHaveProperty('localFolderId');
    expect(composed.vaultRouter?.vaults[1]).not.toHaveProperty('localFolderName');
  });
});

describe('device-local vault authorization identity', () => {
  const row = {
    id: 'default',
    name: 'Primary',
    vault: 'Primary',
    apiKey: 'fixture',
    httpsUrl: 'https://one.invalid',
    httpUrl: '',
    enabled: true,
    localFolderId: 'local-id',
    localFolderName: 'Local'
  };
  const runtime = (vault = row): CompleteOptions => ({
    ...structuredClone(DEFAULT_OPTIONS),
    rest: {
      ...DEFAULT_OPTIONS.rest,
      vault: row.vault,
      apiKey: row.apiKey,
      httpsUrl: row.httpsUrl,
      httpUrl: ''
    },
    vaultRouter: { defaultVaultId: row.id, vaults: [vault] }
  });
  const original = runtime();
  const approved = captureDeviceLocalVaultBindings(original, 'vaultRouter');
  it('preserves an authorized handle across unrelated edits and rejects altered recovery evidence', () => {
    const state = decodeRecoveryBindings({
      version: 1,
      bindings: { default: { ...approved.bindings.default } }
    });
    expect(state).toEqual(approved);
    expect(JSON.stringify(approved)).not.toContain(row.apiKey);
    const updated = composeDeviceLocalVaultBindings(
      { ...original, interfaceTheme: 'dark' },
      approved
    );
    expect(updated.rest.localFolderId).toBe(row.localFolderId);
    expect(updated.vaultRouter?.vaults[0]?.localFolderId).toBe(row.localFolderId);
    const altered = {
      version: 1,
      bindings: { default: { ...approved.bindings.default, targetDigest: 'invalid' } }
    };
    expect(decodeRecoveryBindings(altered)).toBeNull();
    const forged = normalizeDeviceLocalVaultBindingSnapshot({
      version: 1,
      bindings: { default: { ...approved.bindings.default, folderId: 'changed' } }
    });
    expect(composeDeviceLocalVaultBindings(original, forged).rest.localFolderId).toBeUndefined();
  });
  it('does not transfer a directory to different REST settings or a migrated duplicate', () => {
    const changed = runtime();
    changed.rest.vault = 'Unrelated';
    expect(composeDeviceLocalVaultBindings(changed, approved).rest.localFolderId).toBeUndefined();
    changed.vaultRouter?.vaults.push({ ...row, id: 'default~legacy-duplicate-2' });
    expect(
      composeDeviceLocalVaultBindings(changed, approved).vaultRouter?.vaults[0]
    ).not.toHaveProperty('localFolderId');
  });
  it('retains a local folder only for a local edit clearing unused default addresses', () => {
    const initial = {
      ...row,
      httpsUrl: DEFAULT_OPTIONS.rest.httpsUrl ?? '',
      httpUrl: DEFAULT_OPTIONS.rest.httpUrl ?? '',
      apiKey: ''
    };
    const start = runtime(initial);
    const local = captureDeviceLocalVaultBindings(start, 'vaultRouter');
    const cleared = runtime({ ...initial, httpsUrl: '', httpUrl: '' });
    const request = captureDeviceLocalVaultBindings(cleared, 'vaultRouter');
    expect(request).not.toEqual(local);
    expect(retainVaultAuthorizations(cleared, local, local, request, start)).toEqual(request);
    // Neither a remote update, a replacement, nor a dormant grant can do this.
    expect(reconcileDeviceLocalVaultBindings(cleared, local).bindings).toEqual({});
    expect(retainVaultAuthorizations(cleared, local, local, request)).toEqual(local);
    expect(
      retainVaultAuthorizations(cleared, local, { version: 1, bindings: {} }, request, start)
    ).toEqual(local);
    for (const change of [
      { name: 'Other' },
      { vault: 'Other' },
      { httpsUrl: 'https://other.invalid' },
      { apiKey: 'new' }
    ]) {
      const changed = runtime({ ...initial, httpsUrl: '', httpUrl: '', ...change });
      const echoed = captureDeviceLocalVaultBindings(changed, 'vaultRouter');
      expect(retainVaultAuthorizations(changed, local, local, echoed, start)).toEqual(local);
    }
    for (const changed of [{ apiKey: 'configured' }, { httpsUrl: 'https://custom.invalid' }]) {
      const source = runtime({ ...initial, ...changed });
      const bound = captureDeviceLocalVaultBindings(source, 'vaultRouter');
      expect(retainVaultAuthorizations(cleared, bound, bound, request, source)).toEqual(bound);
    }
  });
  it('never treats an echoed old folder as a fresh authorization for another target', () => {
    const other = runtime({ ...row, vault: 'Other' });
    const echoed = captureDeviceLocalVaultBindings(other, 'vaultRouter');
    const retained = retainVaultAuthorizations(other, approved, approved, echoed);
    expect(retained).toEqual(approved);
    expect(
      composeDeviceLocalVaultBindings(other, retained).vaultRouter?.vaults[0]
    ).not.toHaveProperty('localFolderId');
    const fresh = runtime({ ...row, vault: 'Other', localFolderId: 'fresh-id' });
    const confirmed = retainVaultAuthorizations(
      fresh,
      retained,
      reconcileDeviceLocalVaultBindings(fresh, retained),
      captureDeviceLocalVaultBindings(fresh, 'vaultRouter')
    );
    expect(
      composeDeviceLocalVaultBindings(fresh, confirmed).vaultRouter?.vaults[0]?.localFolderId
    ).toBe('fresh-id');
  });
  it.each([
    { name: 'Renamed' },
    { vault: 'Changed' },
    { apiKey: 'rotated' },
    { httpsUrl: 'https://another.invalid' },
    { httpUrl: 'http://other.invalid' },
    { enabled: false }
  ])('does not reuse a local folder after a remote change %j', (change) => {
    const options = runtime({ ...row, ...change });
    const composed = composeDeviceLocalVaultBindings(options, approved);
    expect(composed.vaultRouter?.vaults[0]).not.toHaveProperty('localFolderId');
    expect(composed.rest).not.toHaveProperty('localFolderId');
  });
});
