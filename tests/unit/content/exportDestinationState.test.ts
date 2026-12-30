/* @vitest-environment jsdom */

import { describe, expect, it, vi } from 'vitest';
import {
  ContentExportDestinationState,
  reconcileLiveExportDestinationRow
} from '@content/shared/exportDestinationState';
import { mergeOptions } from '@shared/config/optionsMerger';
import type { IOptionsRepository } from '@shared/repositories/IOptionsRepository';
import type { CompleteOptions } from '@shared/types/options';
import { getRestDefaults } from '../../utils/restDefaults';
import type { ExportDestinationSurfacePreview } from '@ui/stitch-runtime';
import { el, renderRuntimeNode, surfaceComponents } from '@ui/stitch-runtime';
import { exportDestinationRow } from '@ui/stitch-surfaces/builders/surfaceChrome';
import { resolveClipperDestinationId } from '@content/clipper/components/clipperDialogBuildContext';
import { createTaskSuccessSurfaceContent } from '@content/stitch/runtimeSurfaceContent';
import { bindReaderDialogPanelEvents } from '@content/reader/ui/readerDialogPanelEvents';
import { bindVideoDialogPanelEvents } from '@content/video/ui/videoDialogPanelEvents';

const REST_DEFAULTS = getRestDefaults();

function eventPreview(ids: string[]): ExportDestinationSurfacePreview {
  const selected = ids[0] ?? 'downloads';
  return {
    id: selected,
    kind: selected === 'downloads' ? 'downloads' : 'vault',
    label: selected,
    path: 'notes/item.md',
    hasConfiguredVault: ids.some((id) => id !== 'downloads'),
    options: ids.map((id) => ({
      id,
      kind: id === 'downloads' ? 'downloads' : 'vault',
      label: id,
      path: `notes/${id}.md`,
      selected: id === selected
    }))
  };
}

function renderedDestination(onSelect: (id: string) => void): HTMLElement {
  const row = renderRuntimeNode(exportDestinationRow(eventPreview(['downloads'])), {
    appData: createTaskSuccessSurfaceContent(),
    state: { previewTheme: 'dark' },
    el,
    ui: surfaceComponents,
    dispatch: (actionId, _args, _value, event) => {
      if (actionId !== 'export-destination:select') return;
      const id = resolveClipperDestinationId(event);
      if (id) onSelect(id);
    }
  });
  if (!(row instanceof HTMLElement)) throw new Error('Destination row missing');
  return row;
}

function requiredElement(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`Element missing: ${selector}`);
  return element;
}

function requiredButton(root: ParentNode, selector: string): HTMLButtonElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Button missing: ${selector}`);
  return element;
}

function requiredDetails(root: ParentNode, selector: string): HTMLDetailsElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLDetailsElement)) throw new Error(`Details missing: ${selector}`);
  return element;
}

const manualPreviewKey: unknown = expect.stringMatching(/^manual:[a-f0-9]{64}$/u);

describe('real destination renderer event ownership', () => {
  it('dispatches newly inserted nested options exactly once through a stable container', () => {
    const seen: string[] = [];
    const root = document.createElement('div');
    const row = renderedDestination((id) => seen.push(id));
    root.append(row);
    const container = requiredElement(row, '.export-destination-options');
    const downloads = requiredElement(row, '[data-destination-id="downloads"]');
    downloads.click();
    expect(seen).toEqual(['downloads']);
    seen.length = 0;
    expect(reconcileLiveExportDestinationRow(root, eventPreview(['vault-a', 'downloads']))).toBe(
      true
    );
    expect(root.firstChild).toBe(row);
    expect(requiredElement(row, '.export-destination-options')).toBe(container);
    expect(requiredElement(row, '[data-destination-id="downloads"]')).toBe(downloads);
    const inserted = requiredElement(row, '[data-destination-id="vault-a"]');
    requiredElement(inserted, 'span').click();
    expect(seen).toEqual(['vault-a']);
    for (let index = 0; index < 20; index += 1) {
      expect(reconcileLiveExportDestinationRow(root, eventPreview(['vault-a', 'downloads']))).toBe(
        true
      );
    }
    seen.length = 0;
    inserted.click();
    requiredElement(downloads, 'span').click();
    expect(seen).toEqual(['vault-a', 'downloads']);
    seen.length = 0;
    container.click();
    requiredElement(row, 'summary').click();
    if (!(inserted instanceof HTMLButtonElement)) throw new Error('Expected native button');
    inserted.disabled = true;
    requiredElement(inserted, 'span').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(seen).toEqual([]);
    inserted.disabled = false;
    expect(reconcileLiveExportDestinationRow(root, eventPreview(['downloads']))).toBe(true);
    requiredElement(inserted, 'span').click();
    expect(seen).toEqual([]);
  });

  it.each([
    { name: 'Reader', bind: bindReaderDialogPanelEvents },
    { name: 'Video', bind: bindVideoDialogPanelEvents }
  ])('$name retains one delegated owner after cloning and disposes it', ({ bind }) => {
    const direct = vi.fn<(id: string) => void>();
    const root = document.createElement('div');
    root.append(renderedDestination(direct).cloneNode(true));
    const selectDestination = vi.fn<(id: string) => void>();
    const noop = () => undefined;
    const handle = {
      root,
      dialog: root,
      sessionWindow: root,
      sessionModal: root,
      collapseTrigger: document.createElement('button'),
      itemList: root,
      status: root,
      patchChrome: noop,
      updateSessionPresentation: noop,
      dispose: noop
    };
    const handlers = {
      isCollapsed: () => false,
      expandCollapsedPanel: noop,
      finish: noop,
      cancel: noop,
      toggleCollapse: noop,
      selectDestination,
      deleteHighlight: noop,
      saveHighlight: noop,
      focusHighlight: noop,
      focusInput: noop,
      input: noop,
      keydown: noop,
      addCapture: noop,
      deleteCapture: noop,
      toggleScreenshot: noop,
      focusCapture: noop,
      blurInput: noop
    };
    const dispose = bind(handle, handlers);
    expect(reconcileLiveExportDestinationRow(root, eventPreview(['vault-a', 'downloads']))).toBe(
      true
    );
    requiredElement(root, '[data-destination-id="vault-a"] span').click();
    requiredElement(root, '[data-destination-id="downloads"]').click();
    expect(selectDestination.mock.calls).toEqual([['vault-a'], ['downloads']]);
    expect(direct).not.toHaveBeenCalled();
    dispose();
    requiredElement(root, '[data-destination-id="vault-a"]').click();
    expect(selectDestination).toHaveBeenCalledTimes(2);
  });

  it('delegates live add and remove changes to the keyed DOM owner without losing focus', () => {
    const root = document.createElement('div');
    const row = renderedDestination(() => undefined);
    root.append(row);
    document.body.append(root);
    const details = requiredDetails(row, '.export-destination-menu');
    const summary = requiredElement(row, '.export-destination-summary');
    const downloads = requiredButton(row, '[data-destination-id="downloads"]');
    vi.spyOn(downloads, 'matches').mockImplementation((selector) => selector === ':focus-visible');
    details.open = true;
    downloads.focus();

    expect(reconcileLiveExportDestinationRow(root, eventPreview(['downloads', 'vault-a']))).toBe(
      true
    );
    expect(root.firstChild).toBe(row);
    expect(requiredElement(row, '.export-destination-menu')).toBe(details);
    expect(requiredElement(row, '.export-destination-summary')).toBe(summary);
    expect(requiredElement(row, '[data-destination-id="downloads"]')).toBe(downloads);
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(downloads);

    expect(reconcileLiveExportDestinationRow(root, eventPreview(['downloads']))).toBe(true);
    expect(root.firstChild).toBe(row);
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(downloads);
    expect(row.querySelector('[data-destination-id="vault-a"]')).toBeNull();
  });
});

function createOptions(
  vaults: NonNullable<CompleteOptions['vaultRouter']>['vaults']
): CompleteOptions {
  return mergeOptions({
    rest: { vault: '', baseUrl: '', apiKey: '' },
    templates: { article: 'Articles/{title}.md' },
    vaultRouter: {
      defaultVaultId: vaults[0]?.id ?? 'default',
      vaults,
      rules: []
    }
  });
}

function createVault(id: string, name: string) {
  return {
    id,
    name,
    vault: name,
    localFolderId: `folder-${id}`,
    localFolderName: name,
    httpsUrl: `https://localhost:${REST_DEFAULTS.httpsPort}`,
    httpUrl: `http://localhost:${REST_DEFAULTS.httpPort}`,
    apiKey: '',
    enabled: true,
    isDefault: id === 'default'
  };
}

function createPayload() {
  return {
    title: 'Live destination',
    markdown: 'Body',
    type: 'article' as const,
    meta: { url: 'https://example.com/article', domain: 'example.com' }
  };
}

function createRepository(initial: CompleteOptions) {
  let listener: ((options: CompleteOptions) => void) | undefined;
  const unsubscribe = vi.fn();
  const repository: IOptionsRepository = {
    get: vi.fn(() => Promise.resolve(initial)),
    patch: vi.fn(() => Promise.resolve(initial)),
    replace: vi.fn(() => Promise.resolve(initial)),
    onChange: vi.fn((nextListener: (options: CompleteOptions) => void) => {
      listener = nextListener;
      return unsubscribe;
    })
  };

  return {
    repository,
    unsubscribe,
    emit: (options: CompleteOptions) => listener?.(options)
  };
}

describe('ContentExportDestinationState live runtime projection', () => {
  it('keeps the folder prompt through refresh and dispatches only a reviewed REST choice or Downloads', async () => {
    const options = createOptions([createVault('default', 'Notes')]);
    const row = options.vaultRouter?.vaults[0];
    if (!row) throw new Error('Missing vault');
    delete row.localFolderId;
    delete row.localFolderName;
    row.apiKey = 'fixture';
    options.localFolderReview = true;
    const state = new ContentExportDestinationState(
      createRepository(options).repository,
      createPayload
    );
    expect((await state.refresh())?.label).toContain('previous folder');
    expect(await state.confirm(() => {})).toBe(false);
    expect(state.dispatchMetadata).toBeUndefined();
    expect(state.currentPreview?.setupUrl).toBeTruthy();
    state.select('vault:default');
    expect((await state.refresh())?.label).toContain('REST');
    expect(await state.confirm(() => {})).toBe(true);
    expect(state.dispatchMetadata?.previewKey).toMatch(/^manual:/);
    state.select('downloads');
    await state.refresh();
    expect(await state.confirm(() => {})).toBe(true);
    expect(state.dispatchMetadata).toEqual({ kind: 'downloads' });
  });
  it('clears a previous automatic choice when routing is blocked and allows a manual recovery', async () => {
    const options = createOptions([
      createVault('default', 'Notes'),
      createVault('other', 'Research')
    ]);
    const fixture = createRepository(options);
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    expect((await state.refresh())?.id).toBe('vault:default');
    if (!options.vaultRouter) throw new Error('Router fixture missing');
    options.vaultRouter.rules = [
      {
        id: 'r',
        type: 'url-pattern',
        pattern: 'a'.repeat(4097),
        vaultId: 'other',
        enabled: true,
        priority: 1
      }
    ];
    const preview = await state.refresh();
    expect(preview?.options.map((option) => option.selected)).toEqual([false, false, false]);
    expect(preview?.label).toContain('Choose another destination');
    expect(state.metadata).toBeUndefined();
    expect(() => state.requireExportTarget()).toThrow('VAULT_ROUTING_LIMIT');
    // A retry must not silently authorize the automatic target after recovery.
    options.vaultRouter.rules = [];
    expect((await state.refresh())?.id).toBe('');
    const reopened = new ContentExportDestinationState(fixture.repository, createPayload);
    expect((await reopened.refresh())?.id).toBe('vault:default');
    const rollback = state.selectWithRollback('downloads');
    expect((await state.refresh())?.id).toBe('downloads');
    rollback();
    expect(state.metadata).toBeUndefined();
    expect(state.hasExplicitSelection).toBe(false);
    expect(state.currentPreview?.id).toBe('');
    expect((await state.refresh())?.id).toBe('');
    state.select('vault:other');
    expect((await state.refresh())?.id).toBe('vault:other');
    expect(state.metadata).toEqual({
      kind: 'vault',
      vaultId: 'other',
      previewKey: manualPreviewKey
    });
    state.select('downloads');
    expect((await state.refresh())?.id).toBe('downloads');
    expect(state.metadata).toEqual({ kind: 'downloads' });
  });

  it('inserts and renames destination options without replacing the mounted row', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="export-destination-row" data-live-runtime-marker="same-row">
        <details class="export-destination-menu">
          <summary class="export-destination-summary">
            <strong class="export-destination-label">Downloads</strong>
            <span class="export-destination-path">Downloads/live-destination.md</span>
          </summary>
          <div class="export-destination-options">
            <button class="export-destination-option is-selected" data-destination-id="downloads">
              <span class="export-destination-option-label">Downloads</span>
              <span class="export-destination-option-path">Downloads/live-destination.md</span>
            </button>
          </div>
        </details>
        <a class="export-destination-setup-link" href="https://example.com/setup">Configure</a>
      </div>
    `;
    const mountedRow = root.querySelector('.export-destination-row');
    const createPreview = (label: string): ExportDestinationSurfacePreview => ({
      id: 'vault:default',
      kind: 'vault',
      label,
      path: 'Articles/live-destination.md',
      hasConfiguredVault: true,
      options: [
        {
          id: 'vault:default',
          kind: 'vault',
          label,
          path: 'Articles/live-destination.md',
          selected: true
        },
        {
          id: 'downloads',
          kind: 'downloads',
          label: 'Downloads',
          path: 'Downloads/live-destination.md',
          selected: false
        }
      ]
    });

    expect(reconcileLiveExportDestinationRow(root, createPreview('Current Live Vault'))).toBe(true);
    expect(root.querySelector('.export-destination-row')).toBe(mountedRow);
    expect(root.querySelector('.export-destination-label')?.textContent).toBe('Current Live Vault');
    expect(
      Array.from(root.querySelectorAll<HTMLElement>('[data-destination-id]')).map(
        (button) => button.dataset.destinationId
      )
    ).toEqual(['vault:default', 'downloads']);

    expect(reconcileLiveExportDestinationRow(root, createPreview('Live Renamed Vault'))).toBe(true);
    expect(root.querySelector('.export-destination-row')).toBe(mountedRow);
    expect(mountedRow?.getAttribute('data-live-runtime-marker')).toBe('same-row');
    expect(root.querySelector('.export-destination-label')?.textContent).toBe('Live Renamed Vault');
  });

  it('projects configured-vault creation and rename into an already-open implicit destination', async () => {
    const fixture = createRepository(createOptions([]));
    const state = new ContentExportDestinationState(
      fixture.repository,
      createPayload,
      'chrome-extension://test/options/index.html#storage'
    );
    const updates = vi.fn();

    await state.startWatching(updates);
    expect(updates).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'downloads', label: 'Downloads' })
    );

    fixture.emit(createOptions([createVault('default', 'Current Live Vault')]));
    await vi.waitFor(() => {
      expect(updates).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'vault:default', label: 'Current Live Vault' })
      );
    });

    fixture.emit(createOptions([createVault('default', 'Live Renamed Vault')]));
    await vi.waitFor(() => {
      expect(updates).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'vault:default', label: 'Live Renamed Vault' })
      );
    });
    expect(state.metadata).toEqual({ kind: 'vault', vaultId: 'default' });
    // Changing the actual vault under the same ID refreshes the label only.
    expect(() => state.requireExportTarget()).toThrow('VAULT_ROUTING_LIMIT');
    await state.refresh();
    expect(() => state.requireExportTarget()).toThrow('VAULT_ROUTING_LIMIT');
  });

  it('keeps an explicit Downloads selection across later repository changes', async () => {
    const fixture = createRepository(createOptions([]));
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    state.select('downloads');
    const updates = vi.fn();

    await state.startWatching(updates);
    fixture.emit(createOptions([createVault('default', 'Current Live Vault')]));

    await vi.waitFor(() => {
      expect(updates).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'downloads', label: 'Downloads' })
      );
    });
  });

  it('preserves an explicit target and restores summary focus when a focused vault is removed', async () => {
    const fixture = createRepository(createOptions([createVault('vault-a', 'Vault A')]));
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    state.select('vault-a');
    const root = document.createElement('div');
    root.append(renderedDestination(() => undefined));
    document.body.append(root);
    expect(
      reconcileLiveExportDestinationRow(root, eventPreview(['vault:vault-a', 'downloads']))
    ).toBe(true);
    const row = requiredElement(root, '.export-destination-row');
    const details = requiredDetails(row, '.export-destination-menu');
    const summary = requiredElement(row, '.export-destination-summary');
    const vault = requiredButton(row, '[data-destination-id="vault:vault-a"]');
    vi.spyOn(vault, 'matches').mockImplementation((selector) => selector === ':focus-visible');
    details.open = true;
    vault.focus();

    await state.startWatching((preview) => {
      reconcileLiveExportDestinationRow(root, preview);
    });
    details.open = true;
    vault.focus();
    fixture.emit(createOptions([]));

    await vi.waitFor(() => {
      expect(state.metadata).toEqual({
        kind: 'vault',
        vaultId: 'vault-a'
      });
      expect(state.currentPreview).toMatchObject({ id: 'vault:vault-a', label: 'Vault A' });
      expect(state.hasExplicitSelection).toBe(true);
      expect(root.querySelector('[data-destination-id="vault:vault-a"]')).toBeNull();
    });
    expect(root.querySelector('.export-destination-row')).toBe(row);
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    state.select('downloads');
    await state.refresh();
    expect(state.metadata).toEqual({ kind: 'downloads' });
  });

  it.each([
    { input: 'keyboard', focusVisible: true, restoresSummary: true },
    { input: 'pointer', focusVisible: false, restoresSummary: false }
  ])(
    'closes a same-selected $input activation once while preserving a later passive refresh',
    async ({ focusVisible, restoresSummary }) => {
      const fixture = createRepository(createOptions([createVault('vault-a', 'Vault A')]));
      const state = new ContentExportDestinationState(fixture.repository, createPayload);
      state.applyMetadata({ kind: 'vault', vaultId: 'vault-a' });
      const initialPreview = await state.refresh();
      const root = document.createElement('div');
      root.append(renderedDestination(() => undefined));
      document.body.append(root);
      expect(reconcileLiveExportDestinationRow(root, initialPreview)).toBe(true);
      const details = requiredDetails(root, '.export-destination-menu');
      const summary = requiredElement(root, '.export-destination-summary');
      const vault = requiredButton(root, '[data-destination-id="vault:vault-a"]');
      const summaryFocus = vi.spyOn(summary, 'focus');
      vi.spyOn(vault, 'matches').mockImplementation(
        (selector) => selector === ':focus-visible' && focusVisible
      );
      details.open = true;
      vault.focus();

      state.select('vault-a');
      const activatedPreview = await state.refresh();
      expect(reconcileLiveExportDestinationRow(root, activatedPreview)).toBe(true);
      expect(details.open).toBe(false);
      expect(summaryFocus).toHaveBeenCalledTimes(restoresSummary ? 1 : 0);
      expect(document.activeElement).toBe(restoresSummary ? summary : vault);

      details.open = true;
      vault.focus();
      expect(reconcileLiveExportDestinationRow(root, activatedPreview)).toBe(true);
      expect(details.open).toBe(true);
      expect(document.activeElement).toBe(vault);
      expect(summaryFocus).toHaveBeenCalledTimes(restoresSummary ? 1 : 0);
    }
  );

  it.each<{
    boundary: 'repository' | 'preview';
    selection: 'vault-a' | 'downloads';
  }>([
    { boundary: 'repository', selection: 'vault-a' },
    { boundary: 'repository', selection: 'downloads' },
    { boundary: 'preview', selection: 'vault-a' },
    { boundary: 'preview', selection: 'downloads' }
  ])(
    'consumes a failed $boundary activation for $selection without replaying it passively',
    async ({ boundary, selection }) => {
      const options = createOptions([createVault('vault-a', 'Vault A')]);
      const fixture = createRepository(options);
      let failPreview = false;
      const state = new ContentExportDestinationState(fixture.repository, () => {
        if (failPreview) {
          failPreview = false;
          throw new Error('transient preview failure');
        }
        return createPayload();
      });
      state.applyMetadata({ kind: 'vault', vaultId: 'vault-a' });
      const initialPreview = await state.refresh();
      const root = document.createElement('div');
      root.append(renderedDestination(() => undefined));
      document.body.append(root);
      expect(reconcileLiveExportDestinationRow(root, initialPreview)).toBe(true);
      const details = requiredDetails(root, '.export-destination-menu');
      const summary = requiredElement(root, '.export-destination-summary');
      const vault = requiredButton(root, '[data-destination-id="vault:vault-a"]');
      vi.spyOn(vault, 'matches').mockImplementation((selector) => selector === ':focus-visible');
      details.open = true;
      vault.focus();

      state.select(selection);
      if (boundary === 'repository') {
        vi.mocked(fixture.repository.get).mockRejectedValueOnce(
          new Error('transient repository failure')
        );
      } else {
        failPreview = true;
      }
      const failedPreview = await state.refresh();
      expect(reconcileLiveExportDestinationRow(root, failedPreview)).toBe(true);
      expect(details.open).toBe(false);
      expect(document.activeElement).toBe(summary);

      details.open = true;
      vault.focus();
      const passivePreview = await state.refresh();
      expect(reconcileLiveExportDestinationRow(root, passivePreview)).toBe(true);
      expect(details.open).toBe(true);
      expect(document.activeElement).toBe(vault);
      expect(requiredElement(root, '.export-destination-label').textContent).toBe(
        selection === 'downloads' ? 'Downloads' : 'Vault A'
      );
    }
  );

  it('keeps a superseding watch delivery passive after the originating activation attempt closes', async () => {
    const options = createOptions([createVault('vault-a', 'Vault A')]);
    const fixture = createRepository(options);
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    state.applyMetadata({ kind: 'vault', vaultId: 'vault-a' });
    const initialPreview = await state.refresh();
    const root = document.createElement('div');
    root.append(renderedDestination(() => undefined));
    document.body.append(root);
    expect(reconcileLiveExportDestinationRow(root, initialPreview)).toBe(true);
    const details = requiredDetails(root, '.export-destination-menu');
    const summary = requiredElement(root, '.export-destination-summary');
    const vault = requiredButton(root, '[data-destination-id="vault:vault-a"]');
    vi.spyOn(vault, 'matches').mockImplementation((selector) => selector === ':focus-visible');

    let releaseLoad: ((value: CompleteOptions) => void) | undefined;
    const delayedLoad = new Promise<CompleteOptions>((resolve) => {
      releaseLoad = resolve;
    });
    vi.mocked(fixture.repository.get).mockReturnValueOnce(delayedLoad);
    let watchPreview: ExportDestinationSurfacePreview | undefined;
    state.watch((preview) => {
      watchPreview = preview;
    });
    details.open = true;
    vault.focus();
    state.select('downloads');
    const activationRefresh = state.refresh();
    fixture.emit(options);
    releaseLoad?.(options);

    const activationPreview = await activationRefresh;
    await vi.waitFor(() => expect(watchPreview?.id).toBe('downloads'));
    expect(reconcileLiveExportDestinationRow(root, activationPreview)).toBe(true);
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);

    details.open = true;
    vault.focus();
    expect(reconcileLiveExportDestinationRow(root, watchPreview)).toBe(true);
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(vault);
    expect(requiredElement(root, '.export-destination-label').textContent).toBe('Downloads');
  });

  it('unsubscribes once and ignores a queued live delivery after disposal', async () => {
    let releasePayload: (() => void) | undefined;
    const fixture = createRepository(createOptions([]));
    const state = new ContentExportDestinationState(fixture.repository, () => {
      if (!releasePayload) {
        return createPayload();
      }
      releasePayload();
      return createPayload();
    });
    const updates = vi.fn();

    await state.startWatching(updates);
    updates.mockClear();
    const queued = new Promise<void>((resolve) => {
      releasePayload = resolve;
    });
    fixture.emit(createOptions([createVault('default', 'Late Vault')]));
    state.dispose();
    state.dispose();
    await queued;
    await Promise.resolve();

    expect(fixture.unsubscribe).toHaveBeenCalledTimes(1);
    expect(updates).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'blocks a stale choice after a read failure (manual=%s)',
    async (manual) => {
      const fixture = createRepository(createOptions([createVault('default', 'Original')]));
      const state = new ContentExportDestinationState(fixture.repository, createPayload);
      if (manual) state.select('vault:default');
      await state.refresh();
      vi.mocked(fixture.repository.get).mockRejectedValueOnce(new Error('read failed'));
      await state.refresh();
      expect(() => state.requireExportTarget()).toThrow('VAULT_ROUTING_LIMIT');
      expect(state.currentPreview?.id).toBe('');
      expect(state.metadata).toBeUndefined();
      const reopened = new ContentExportDestinationState(fixture.repository, createPayload);
      reopened.applyMetadata(state.metadata, true);
      await reopened.refresh();
      await expect(reopened.checkedTarget(vi.fn())).rejects.toThrow('VAULT_ROUTING_LIMIT');
    }
  );

  it('requires a fresh choice for a destinationless draft even if a previous session already selected a vault', async () => {
    const fixture = createRepository(createOptions([createVault('default', 'Original')]));
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    await state.refresh();
    state.select('vault:default');
    await state.refresh();
    state.applyMetadata(undefined, true);
    expect((await state.refresh())?.id).toBe('');
    await expect(state.checkedTarget(vi.fn())).rejects.toThrow('VAULT_ROUTING_LIMIT');
    expect(state.metadata).toBeUndefined();
    state.select('vault:default');
    await state.refresh();
    expect((await state.checkedTarget(vi.fn()))?.id).toBe('vault:default');
    const restored = new ContentExportDestinationState(fixture.repository, createPayload);
    restored.applyMetadata(state.metadata, true);
    await restored.refresh();
    expect((await restored.checkedTarget(vi.fn()))?.id).toBe('vault:default');
  });

  it('pins a manual destination even when the same ID is reused', async () => {
    const options = createOptions([createVault('default', 'Original')]);
    const fixture = createRepository(options);
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    await state.refresh();
    state.select('vault:default');
    await state.refresh();
    const saved = state.metadata;
    if (!options.vaultRouter) throw new Error('Missing fixture');
    options.vaultRouter.vaults[0].httpUrl = 'http://localhost:27197';
    await state.refresh();
    expect(() => state.requireExportTarget()).toThrow('VAULT_ROUTING_LIMIT');
    const restored = new ContentExportDestinationState(fixture.repository, createPayload);
    restored.applyMetadata(saved);
    await restored.refresh();
    expect(() => restored.requireExportTarget()).toThrow('VAULT_ROUTING_LIMIT');
    restored.select('vault:default');
    await restored.refresh();
    expect(restored.requireExportTarget()?.id).toBe('vault:default');
  });

  it('requires reselection after an automatic preview changes during confirmation', async () => {
    const options = createOptions([createVault('default', 'Original')]);
    const fixture = createRepository(options);
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    await state.refresh();
    if (!options.vaultRouter) throw new Error('Missing fixture');
    options.vaultRouter.vaults[0].apiKey = 'different';
    await expect(state.checkedTarget(vi.fn())).rejects.toThrow('VAULT_ROUTING_LIMIT');
    await state.refresh();
    expect(() => state.requireExportTarget()).toThrow('VAULT_ROUTING_LIMIT');
    const restored = new ContentExportDestinationState(fixture.repository, createPayload);
    restored.applyMetadata(state.metadata, true);
    await restored.refresh();
    await expect(restored.checkedTarget(vi.fn())).rejects.toThrow('VAULT_ROUTING_LIMIT');
    restored.select('vault:default');
    await restored.refresh();
    expect((await restored.checkedTarget(vi.fn()))?.id).toBe('vault:default');
  });

  it('cannot turn a missing hand-picked vault into an unchecked queued request', async () => {
    const fixture = createRepository(createOptions([]));
    const state = new ContentExportDestinationState(fixture.repository, createPayload);
    state.applyMetadata({ kind: 'vault', vaultId: 'missing' });
    await state.refresh();
    await expect(state.checkedTarget(vi.fn())).rejects.toThrow('VAULT_ROUTING_LIMIT');
  });
});
