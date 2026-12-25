/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionPanelController } from '../../../../src/content/shared/panels/sessionPanelController';
import { ReaderDialogPanel } from '../../../../src/content/reader/ui/ReaderDialogPanel';
import type {
  ReaderPanelCallbacks,
  ReaderPanelHighlight,
  ReaderPanelTexts
} from '../../../../src/content/reader/application/readerPanelModel';
import { panelStyleSheetManager } from '../../../../src/content/shared/panels/styleSheetManager';
import type { StyleAttachmentHandle } from '../../../../src/ui/foundation/style-host';
import type { ExportDestinationSurfacePreview } from '../../../../src/ui/stitch-runtime';
import { testPlatformHarness } from '../../../setup/productSetup';

vi.mock('@content/runtime/popupCoordinatorAccess', () => ({
  resolveContentPopupCoordinator: () => null
}));

function createReaderPanelTexts(): ReaderPanelTexts {
  return {
    title: 'Reader Panel',
    status: 'Ready',
    counter: '{count} highlights',
    counterZero: 'No highlights',
    finish: 'Finish',
    cancel: 'Cancel',
    hint: 'Select text to highlight',
    highlightEditLabel: 'Edit',
    highlightDeleteLabel: 'Delete',
    highlightNoComment: 'Add note',
    highlightSaveLabel: 'Save',
    highlightCancelLabel: 'Cancel',
    highlightEditPlaceholder: 'Enter note',
    highlightFocusLabel: 'Focus {index}'
  };
}

function createReaderPanelCallbacks(): ReaderPanelCallbacks {
  return {
    onFinish: vi.fn(),
    onCancel: vi.fn(),
    onDeleteHighlight: vi.fn(),
    onFocusHighlight: vi.fn(),
    onSubmitHighlightEdit: vi.fn()
  };
}

function createHighlight(overrides: Partial<ReaderPanelHighlight> = {}): ReaderPanelHighlight {
  return {
    id: 'h-1',
    index: 1,
    excerpt: 'Selected text',
    fullText: 'Selected text',
    comment: '',
    commentPreview: '',
    timestamp: Date.now(),
    ...overrides
  };
}

function createDestination(
  label: string,
  options: ExportDestinationSurfacePreview['options'],
  overrides: Partial<ExportDestinationSurfacePreview> = {}
): ExportDestinationSurfacePreview {
  return {
    id: options.find((option) => option.selected)?.id ?? 'downloads',
    kind: options.find((option) => option.selected)?.kind ?? 'downloads',
    label,
    path: `${label}/reader.md`,
    hasConfiguredVault: options.some((option) => option.kind === 'vault'),
    options,
    ...overrides
  };
}

function flushPanelPersistence(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

type StyleAttachmentHandleMock = StyleAttachmentHandle & {
  refresh: ReturnType<typeof vi.fn<StyleAttachmentHandle['refresh']>>;
  dispose: ReturnType<typeof vi.fn<StyleAttachmentHandle['dispose']>>;
};

function createStyleAttachmentHandle(root: ShadowRoot): StyleAttachmentHandleMock {
  return {
    ready: Promise.resolve({ status: 'ready' }),
    refresh: vi.fn<StyleAttachmentHandle['refresh']>(() => Promise.resolve({ status: 'ready' })),
    dispose: vi.fn(() => {
      expect(root.host.isConnected).toBe(true);
    })
  };
}

describe('ReaderDialogPanel', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reuses one style attachment across rerenders and disposes it before removal', async () => {
    const handles: StyleAttachmentHandleMock[] = [];
    const attach = vi
      .spyOn(panelStyleSheetManager, 'applyReaderStyles')
      .mockImplementation((root) => {
        const handle = createStyleAttachmentHandle(root);
        handles.push(handle);
        return handle;
      });
    const first = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    first.mount();
    await flushPanelPersistence();
    first.update({ hint: 'Updated' });
    first.destroy();
    first.destroy();
    const second = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    second.mount();
    second.destroy();
    second.destroy();

    expect(attach).toHaveBeenCalledTimes(2);
    const [firstHandle, secondHandle] = handles;
    if (!firstHandle || !secondHandle) throw new Error('fresh style handles missing');
    expect(firstHandle).not.toBe(secondHandle);
    expect(firstHandle.refresh).not.toHaveBeenCalled();
    expect(secondHandle.refresh).not.toHaveBeenCalled();
    await expect(firstHandle.ready).resolves.toEqual({ status: 'ready' });
    await expect(secondHandle.ready).resolves.toEqual({ status: 'ready' });
    handles.forEach((handle) => expect(handle.dispose).toHaveBeenCalledTimes(1));
    expect(first.element.isConnected).toBe(false);
    expect(second.element.isConnected).toBe(false);
  });

  it('keeps the initial style attachment pending across early rerenders', async () => {
    let resolveReady!: (result: { status: 'ready' }) => void;
    const ready = new Promise<{ status: 'ready' }>((resolve) => {
      resolveReady = resolve;
    });
    const handle: StyleAttachmentHandleMock = {
      ready,
      refresh: vi.fn(() => Promise.resolve({ status: 'ready' })),
      dispose: vi.fn()
    };
    vi.spyOn(panelStyleSheetManager, 'applyReaderStyles').mockReturnValue(handle);
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });

    panel.show();
    panel.update({ hint: 'Updated before styles resolve' });

    expect(handle.refresh).not.toHaveBeenCalled();
    expect(panel.element.isConnected).toBe(true);
    expect(panel.element.hidden).toBe(true);
    expect(panel.element.getAttribute('aria-busy')).toBe('true');

    resolveReady({ status: 'ready' });
    await vi.waitFor(() => expect(panel.element.hidden).toBe(false));
    expect(panel.element.hasAttribute('aria-busy')).toBe(false);

    panel.update({ hint: 'Updated after styles resolve' });
    expect(handle.refresh).not.toHaveBeenCalled();
    panel.destroy();
  });

  it('keeps the managed fallback style node stable across incremental updates', async () => {
    const applyStyles = panelStyleSheetManager.applyReaderStyles.bind(panelStyleSheetManager);
    const attachments: StyleAttachmentHandle[] = [];
    vi.spyOn(panelStyleSheetManager, 'applyReaderStyles').mockImplementation((root) => {
      const attachment = applyStyles(root);
      attachments.push(attachment);
      return attachment;
    });
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount();
    const [attachment] = attachments;
    if (!attachment) throw new Error('style attachment missing');
    await expect(attachment.ready).resolves.toEqual({ status: 'ready' });
    const shadow = panel.element.shadowRoot;
    await vi.waitFor(() =>
      expect(
        shadow?.querySelector('style[data-aiob-style-bridge="panel-reader-style-pack"]')
      ).toBeTruthy()
    );
    const initialStyle = shadow?.querySelector<HTMLStyleElement>(
      'style[data-aiob-style-bridge="panel-reader-style-pack"]'
    );

    panel.update({ hint: 'Rerendered' });
    await vi.waitFor(() =>
      expect(shadow?.querySelector('style[data-aiob-style-bridge="panel-reader-style-pack"]')).toBe(
        initialStyle
      )
    );
    const restoredStyle = shadow?.querySelector<HTMLStyleElement>(
      'style[data-aiob-style-bridge="panel-reader-style-pack"]'
    );

    expect(initialStyle).toBeTruthy();
    expect(initialStyle?.isConnected).toBe(true);
    expect(restoredStyle).toBeTruthy();
    expect(restoredStyle).toBe(initialStyle);
    panel.destroy();
    expect(restoredStyle?.isConnected).toBe(false);
  });

  it('mounts reader panel with the stable aiob-reader-panel id', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });

    panel.mount(document.body);

    expect(panel.element.id).toBe('aiob-reader-panel');
    expect(document.getElementById('aiob-reader-panel')).toBe(panel.element);

    panel.destroy();
  });

  it('projects destination insertion and rename without replacing the mounted row', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount(document.body);
    panel.updateDestination(
      createDestination(
        'Downloads',
        [
          {
            id: 'downloads',
            kind: 'downloads',
            label: 'Downloads',
            path: 'Downloads/reader.md',
            selected: true
          }
        ],
        {
          hasConfiguredVault: false,
          setupUrl: 'chrome-extension://test/options/index.html#storage'
        }
      )
    );

    const shadow = panel.element.shadowRoot;
    const mountedRow = shadow?.querySelector<HTMLElement>('.export-destination-row');
    if (!mountedRow) throw new Error('mounted Reader destination row missing');
    mountedRow.dataset.liveRuntimeMarker = 'reader-row';

    panel.updateDestination(
      createDestination('Current Live Vault', [
        {
          id: 'live-vault',
          kind: 'vault',
          label: 'Current Live Vault',
          path: 'Current Live Vault/reader.md',
          selected: true
        },
        {
          id: 'downloads',
          kind: 'downloads',
          label: 'Downloads',
          path: 'Downloads/reader.md',
          selected: false
        }
      ])
    );

    expect(shadow?.querySelector('.export-destination-row')).toBe(mountedRow);
    expect(mountedRow.dataset.liveRuntimeMarker).toBe('reader-row');
    expect(mountedRow.querySelector('.export-destination-label')?.textContent).toBe(
      'Current Live Vault'
    );
    expect(mountedRow.querySelector('.export-destination-path')?.textContent).toBe(
      'Current Live Vault/reader.md'
    );
    expect(
      Array.from(mountedRow.querySelectorAll<HTMLElement>('.export-destination-option')).map(
        (button) => ({
          id: button.dataset.destinationId,
          selected: button.classList.contains('is-selected')
        })
      )
    ).toEqual([
      { id: 'live-vault', selected: true },
      { id: 'downloads', selected: false }
    ]);
    expect(mountedRow.querySelector('.export-destination-setup-link')).toBeNull();

    panel.updateDestination(
      createDestination('Live Renamed Vault', [
        {
          id: 'live-vault',
          kind: 'vault',
          label: 'Live Renamed Vault',
          path: 'Live Renamed Vault/reader.md',
          selected: true
        },
        {
          id: 'downloads',
          kind: 'downloads',
          label: 'Downloads',
          path: 'Downloads/reader.md',
          selected: false
        }
      ])
    );

    expect(shadow?.querySelector('.export-destination-row')).toBe(mountedRow);
    expect(mountedRow.dataset.liveRuntimeMarker).toBe('reader-row');
    expect(mountedRow.querySelector('.export-destination-label')?.textContent).toBe(
      'Live Renamed Vault'
    );

    const destinationDetails = mountedRow.querySelector<HTMLDetailsElement>(
      '.export-destination-menu'
    );
    const destinationSummary = mountedRow.querySelector<HTMLElement>('.export-destination-summary');
    const destinationOptions = Array.from(
      mountedRow.querySelectorAll<HTMLElement>('.export-destination-option')
    );
    if (!destinationDetails || !destinationSummary) {
      throw new Error('Reader destination identity fixture missing');
    }
    destinationSummary.focus();
    const expectDestinationIdentity = () => {
      expect(shadow?.querySelector('.export-destination-row')).toBe(mountedRow);
      expect(mountedRow.querySelector('.export-destination-menu')).toBe(destinationDetails);
      expect(mountedRow.querySelector('.export-destination-summary')).toBe(destinationSummary);
      expect(
        Array.from(mountedRow.querySelectorAll<HTMLElement>('.export-destination-option'))
      ).toEqual(destinationOptions);
      expect(shadow?.activeElement).toBe(destinationSummary);
    };

    panel.update({ hint: 'Force a normal Reader rerender' });
    expectDestinationIdentity();
    expect(shadow?.querySelector('.export-destination-label')?.textContent).toBe(
      'Live Renamed Vault'
    );
    expect(shadow?.querySelector('.export-destination-path')?.textContent).toBe(
      'Live Renamed Vault/reader.md'
    );
    panel.updateCount(2);
    expectDestinationIdentity();
    panel.setHighlights([createHighlight({ id: 'h-1', index: 1 })]);
    expectDestinationIdentity();

    panel.destroy();
  });

  it('focuses the newest highlight note input when a reader selection is added', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount(document.body);

    panel.setHighlights(
      [
        {
          id: 'h-1',
          index: 1,
          excerpt: 'Selected text',
          fullText: 'Selected text',
          comment: '',
          commentPreview: '',
          timestamp: Date.now()
        }
      ],
      { focusHighlightId: 'h-1' }
    );

    const noteInput = panel.element.shadowRoot?.querySelector('[data-highlight-input="h-1"]');
    expect(panel.element.shadowRoot?.activeElement).toBe(noteInput);

    panel.update({ hint: 'Updated hint after capture' });
    expect(panel.element.shadowRoot?.activeElement).toBe(
      panel.element.shadowRoot?.querySelector('[data-highlight-input="h-1"]')
    );

    panel.destroy();
  });

  it('focuses the newly inserted highlight note input when document order places it between existing notes', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount(document.body);
    const first = createHighlight({ id: 'h-1', index: 1 });
    const last = createHighlight({ id: 'h-3', index: 2 });
    panel.setHighlights([first, last]);

    panel.setHighlights(
      [
        createHighlight({ id: 'h-1', index: 1 }),
        createHighlight({ id: 'h-2', index: 2 }),
        createHighlight({ id: 'h-3', index: 3 })
      ],
      { focusHighlightId: 'h-2' }
    );

    expect(panel.element.shadowRoot?.activeElement).toBe(
      panel.element.shadowRoot?.querySelector('[data-highlight-input="h-2"]')
    );

    panel.destroy();
  });

  it('does not focus a note input when highlights hydrate without an explicit focus target', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount(document.body);
    const restoredFirst = createHighlight({ id: 'saved-1', index: 1 });
    const restoredSecond = createHighlight({ id: 'saved-2', index: 2 });

    panel.setHighlights([restoredFirst, restoredSecond]);

    expect(panel.element.shadowRoot?.activeElement).not.toBe(
      panel.element.shadowRoot?.querySelector('[data-highlight-input="saved-2"]')
    );

    panel.destroy();
  });

  it('preserves the loaded panel icon element across highlight rerenders', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks(),
      resolveAssetUrl: (path) => `chrome-extension://mock/${path}`
    });

    const iconBefore = panel.element.shadowRoot?.querySelector<HTMLImageElement>(
      '.surface-window-icon-image'
    );
    panel.setHighlights([createHighlight({ id: 'h-1', index: 1 })]);
    const iconAfterAdd = panel.element.shadowRoot?.querySelector<HTMLImageElement>(
      '.surface-window-icon-image'
    );
    panel.setHighlights([
      createHighlight({ id: 'h-1', index: 1 }),
      createHighlight({ id: 'h-2', index: 2 })
    ]);
    const iconAfterUpdate = panel.element.shadowRoot?.querySelector<HTMLImageElement>(
      '.surface-window-icon-image'
    );

    expect(iconBefore).toBeInstanceOf(HTMLImageElement);
    expect(iconBefore?.src).toBe('chrome-extension://mock/icons/60x60/zendio_icon_readingt.png');
    expect(iconAfterAdd).toBe(iconBefore);
    expect(iconAfterUpdate).toBe(iconBefore);

    panel.destroy();
  });

  it('reports editing only while the highlight note input keeps focus', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount(document.body);

    panel.setHighlights(
      [
        {
          id: 'h-1',
          index: 1,
          excerpt: 'Selected text',
          fullText: 'Selected text',
          comment: '',
          commentPreview: '',
          timestamp: Date.now()
        }
      ],
      { focusHighlightId: 'h-1' }
    );

    expect(panel.isEditing()).toBe(true);
    panel.element.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="export-btn"]')?.focus();

    expect(panel.isEditing()).toBe(false);

    panel.destroy();
  });

  it('preserves unsaved highlight note drafts when additional highlights render', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount(document.body);
    const first = createHighlight({ id: 'h-1', index: 1 });
    const second = createHighlight({ id: 'h-2', index: 2 });
    panel.setHighlights([first, second]);

    const secondInput = panel.element.shadowRoot?.querySelector<HTMLInputElement>(
      '[data-highlight-input="h-2"]'
    );
    expect(secondInput).toBeTruthy();
    if (!secondInput) {
      throw new Error('second highlight input missing');
    }
    secondInput.value = 'second draft';
    secondInput.dispatchEvent(new Event('input', { bubbles: true }));

    panel.setHighlights([first, second, createHighlight({ id: 'h-3', index: 3 })], {
      focusHighlightId: 'h-3'
    });

    expect(
      panel.element.shadowRoot?.querySelector<HTMLInputElement>('[data-highlight-input="h-2"]')
        ?.value
    ).toBe('second draft');
    expect(panel.element.shadowRoot?.activeElement).toBe(
      panel.element.shadowRoot?.querySelector('[data-highlight-input="h-3"]')
    );

    panel.destroy();
  });

  it.each(['setHighlights', 'update'])(
    '%s refreshes confirmed comments and keeps only a newer pending edit on rollback',
    (mode) => {
      const panel = new ReaderDialogPanel({
        texts: createReaderPanelTexts(),
        callbacks: createReaderPanelCallbacks()
      });
      panel.mount();
      try {
        const first = createHighlight({ comment: 'previous' });
        const second = createHighlight({ id: 'h-2', index: 2, comment: 'working' });
        const field = (id: string) =>
          panel.element.shadowRoot?.querySelector<HTMLTextAreaElement>(
            `[data-highlight-input="${id}"]`
          );
        panel.setHighlights([first, second]);
        const editing = field(second.id);
        if (!editing) throw new Error('Missing highlight note input');
        editing.value = 'still typing';
        editing.dispatchEvent(new Event('input', { bubbles: true }));
        for (const comment of ['accepted', 'previous']) {
          const highlights = [
            { ...first, comment },
            { ...second, comment: 'earlier edit' }
          ];
          if (mode === 'setHighlights') panel.setHighlights(highlights);
          else panel.update({ highlights });
          expect(field(first.id)?.value).toBe(comment);
          expect(panel.snapshotCommentDrafts()).toEqual({ 'h-2': 'still typing' });
        }
      } finally {
        panel.destroy();
      }
    }
  );

  it('hydrates saved highlight note drafts without submitting them', () => {
    const callbacks = createReaderPanelCallbacks();
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks
    });
    panel.mount(document.body);
    panel.setHighlights([createHighlight({ id: 'h-1', index: 1 })]);

    panel.hydrateCommentDrafts({
      'h-1': 'restored draft'
    });

    expect(
      panel.element.shadowRoot?.querySelector<HTMLInputElement>('[data-highlight-input="h-1"]')
        ?.value
    ).toBe('restored draft');
    expect(panel.snapshotCommentDrafts()).toEqual({
      'h-1': 'restored draft'
    });
    expect(callbacks.onSubmitHighlightEdit).not.toHaveBeenCalled();

    panel.destroy();
  });

  it('keeps the note draft when delete fails through the real panel action', async () => {
    const callbacks = createReaderPanelCallbacks();
    callbacks.onDeleteHighlight = vi.fn().mockRejectedValueOnce(new Error('delete failed'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const observedDrafts: Array<Record<string, string>> = [];
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks,
      onCommentDraftChange: (drafts) => {
        observedDrafts.push({ ...drafts });
      }
    });
    panel.mount(document.body);
    panel.setHighlights([createHighlight({ id: 'h-1', index: 1 })]);

    const input = panel.element.shadowRoot?.querySelector<HTMLInputElement>(
      '[data-highlight-input="h-1"]'
    );
    expect(input).toBeTruthy();
    if (!input) {
      throw new Error('highlight input missing');
    }
    input.value = 'draft to keep';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const deleteButton = panel.element.shadowRoot?.querySelector<HTMLButtonElement>(
      '[data-highlight-id="h-1"] [data-action-id="reader:delete"]'
    );
    expect(deleteButton).toBeTruthy();
    if (!deleteButton) {
      throw new Error('delete button missing');
    }

    deleteButton.click();
    await flushPanelPersistence();

    expect(callbacks.onDeleteHighlight).toHaveBeenCalledWith('h-1');
    expect(observedDrafts.at(-1)).toEqual({
      'h-1': 'draft to keep'
    });
    expect(panel.snapshotCommentDrafts()).toEqual({
      'h-1': 'draft to keep'
    });
    expect(
      panel.element.shadowRoot?.querySelector<HTMLInputElement>('[data-highlight-input="h-1"]')
        ?.value
    ).toBe('draft to keep');

    panel.destroy();
    warnSpy.mockRestore();
  });

  it('flushes unsaved highlight note drafts before finishing', async () => {
    const callbacks = createReaderPanelCallbacks();
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks
    });
    panel.mount(document.body);
    panel.setHighlights([createHighlight({ id: 'h-1', index: 1 })]);

    const input = panel.element.shadowRoot?.querySelector<HTMLInputElement>(
      '[data-highlight-input="h-1"]'
    );
    expect(input).toBeTruthy();
    if (!input) {
      throw new Error('highlight input missing');
    }
    input.value = 'finish draft';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    panel.element.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="export-btn"]')?.click();
    await flushPanelPersistence();

    expect(callbacks.onSubmitHighlightEdit).toHaveBeenCalledWith('h-1', 'finish draft');
    expect(callbacks.onFinish).toHaveBeenCalledTimes(1);
    expect(vi.mocked(callbacks.onSubmitHighlightEdit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(callbacks.onFinish).mock.invocationCallOrder[0] ?? 0
    );

    panel.destroy();
  });

  it('cancels only for the true outside-dialog overlay', () => {
    const callbacks = createReaderPanelCallbacks();
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks
    });
    panel.show();
    const shadow = panel.element.shadowRoot;
    const insideSelectors = [
      '.resource-modal-header',
      '.resource-modal-body',
      '.session-panel-rail',
      '.session-panel-resize-handle',
      '.session-panel-height-resize-handle',
      '.reader-surface-window'
    ];

    insideSelectors.forEach((selector) => {
      const element = shadow?.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`reader dialog target missing: ${selector}`);
      element.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    });

    expect(callbacks.onCancel).not.toHaveBeenCalled();

    shadow
      ?.querySelector<HTMLButtonElement>('[data-action-id="reader:cancel"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);

    shadow
      ?.querySelector<HTMLElement>('.resource-modal-overlay')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(2);

    panel.destroy();
  });

  it('restores and persists the reader floating panel collapsed state', async () => {
    await testPlatformHarness.storage.local.set('aiob.sessionPanel.collapsed', true);
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.show();

    await flushPanelPersistence();

    expect(
      panel.element.shadowRoot
        ?.querySelector('.resource-modal--session')
        ?.classList.contains('is-collapsed')
    ).toBe(true);

    panel.element.shadowRoot
      ?.querySelector<HTMLElement>('.reader-surface-window')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(await testPlatformHarness.storage.local.get('aiob.sessionPanel.collapsed')).toBe(false);
    expect(
      panel.element.shadowRoot
        ?.querySelector('.resource-modal--session')
        ?.classList.contains('is-collapsed')
    ).toBe(false);

    panel.destroy();
  });

  it('keeps restored collapse on hydrate and expands when a new focused highlight is added', async () => {
    await testPlatformHarness.storage.local.set('aiob.sessionPanel.collapsed', true);
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    const first = createHighlight({ id: 'h-1', index: 1 });
    const second = createHighlight({ id: 'h-2', index: 2 });
    panel.show();

    await flushPanelPersistence();
    panel.setHighlights([first]);

    expect(
      panel.element.shadowRoot
        ?.querySelector('.resource-modal--session')
        ?.classList.contains('is-collapsed')
    ).toBe(true);
    expect(await testPlatformHarness.storage.local.get('aiob.sessionPanel.collapsed')).toBe(true);

    panel.setHighlights([first, second], { focusHighlightId: second.id });

    expect(
      panel.element.shadowRoot
        ?.querySelector('.resource-modal--session')
        ?.classList.contains('is-collapsed')
    ).toBe(false);
    expect(await testPlatformHarness.storage.local.get('aiob.sessionPanel.collapsed')).toBe(false);

    panel.destroy();
  });

  it('focuses reader controls through the shared content dialog focus helper', async () => {
    const { focusContentDialogElement } =
      await import('../../../../src/ui/hosts/content/contentDialogFocus');
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    panel.mount(document.body);
    panel.setHighlights([
      {
        id: 'h-1',
        index: 1,
        excerpt: 'Selected text',
        fullText: 'Selected text',
        comment: '',
        commentPreview: '',
        timestamp: Date.now()
      }
    ]);

    panel.element.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="export-btn"]')?.focus();
    expect(
      focusContentDialogElement(panel.element.shadowRoot, '[data-highlight-input="h-1"]')
    ).toBe(true);
    expect(panel.element.shadowRoot?.activeElement).toBe(
      panel.element.shadowRoot?.querySelector('[data-highlight-input="h-1"]')
    );

    panel.destroy();
  });

  it('skips only duplicate hint updates and still renders the count', () => {
    const texts = createReaderPanelTexts();
    const panel = new ReaderDialogPanel({ texts, callbacks: createReaderPanelCallbacks() });
    const update = vi.spyOn(SessionPanelController.prototype, 'updateHint');
    const fullUpdate = vi.spyOn(SessionPanelController.prototype, 'update');
    panel.updateHint(texts.hint);
    expect(update).not.toHaveBeenCalled();
    panel.updateHint('Updated hint');
    panel.updateHint('Updated hint');
    expect(update).toHaveBeenCalledTimes(1);
    expect(panel.element.shadowRoot?.textContent).toContain('Updated hint');
    panel.updateHint('');
    expect(panel.element.shadowRoot?.querySelector('[data-session-status]')?.textContent).toBe(
      texts.status
    );
    expect(fullUpdate).not.toHaveBeenCalled();
    panel.updateCount(2);
    expect(panel.element.shadowRoot?.textContent).toContain('2 highlights');
    panel.destroy();
  });

  it('updates just the counter during typing and keeps the note with its ID across list changes', async () => {
    const callbacks = createReaderPanelCallbacks();
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks
    });
    panel.mount();
    const first = createHighlight();
    const second = createHighlight({ id: 'h-2', index: 2 });
    panel.setHighlights([first, second]);
    const root = panel.element.shadowRoot;
    const field = root?.querySelector<HTMLTextAreaElement>('[data-highlight-input="h-1"]');
    if (!field) throw new Error('Missing highlight note input');
    field.focus();
    field.value = 'Pending note';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.setSelectionRange(2, 5);
    const update = vi.spyOn(SessionPanelController.prototype, 'update');
    panel.updateCount(0);
    expect(root?.querySelector('.session-counter')?.textContent).toBe('No highlights');
    panel.updateCount(2);
    expect(root?.querySelector('.session-counter')?.textContent).toBe('2 highlights');
    expect(update).not.toHaveBeenCalled();
    expect(root?.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 5]);

    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    panel.setHighlights([{ ...first, comment: 'earlier edit' }, second]);
    expect(root?.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 5]);
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })
    );
    field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await Promise.resolve();
    expect(callbacks.onSubmitHighlightEdit).not.toHaveBeenCalled();

    panel.setHighlights([
      { ...second, index: 1 },
      { ...first, index: 2 }
    ]);
    panel.updateCount(1);
    panel.setHighlights([first]);
    expect(root?.querySelector('[data-highlight-input="h-1"]')).toBe(field);
    expect(field.value).toBe('Pending note');
    expect(panel.snapshotCommentDrafts()).toEqual({ 'h-1': 'Pending note' });
    panel.destroy();
  });

  it('keeps the reader shell, status and unchanged keyed items stable across 100 updates', () => {
    const panel = new ReaderDialogPanel({
      texts: createReaderPanelTexts(),
      callbacks: createReaderPanelCallbacks()
    });
    const highlights = Array.from({ length: 20 }, (_, index) =>
      createHighlight({ id: `h-${index + 1}`, index: index + 1, excerpt: `Excerpt ${index + 1}` })
    );
    panel.setHighlights(highlights);
    const shadow = panel.element.shadowRoot;
    const shell = shadow?.querySelector('.reader-surface-window');
    const list = shadow?.querySelector('.session-item-list');
    const first = shadow?.querySelector('[data-highlight-id="h-1"]');
    const last = shadow?.querySelector('[data-highlight-id="h-20"]');
    const status = shadow?.querySelector('[data-session-status]');
    const preview = first?.querySelector<HTMLElement>('.session-item-primary-line');
    preview?.click();

    for (let index = 0; index < 100; index += 1) panel.updateHint(`Status ${index}`);
    panel.updateCount(21);
    panel.setHighlights(
      highlights.map((item) => (item.id === 'h-10' ? { ...item, excerpt: 'Changed' } : item))
    );

    expect(shadow?.querySelector('.reader-surface-window')).toBe(shell);
    expect(shadow?.querySelector('.session-item-list')).toBe(list);
    expect(shadow?.querySelector('[data-highlight-id="h-1"]')).toBe(first);
    expect(shadow?.querySelector('[data-highlight-id="h-20"]')).toBe(last);
    expect(shadow?.querySelector('[data-session-status]')).toBe(status);
    expect(status?.getAttribute('role')).toBe('status');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(first?.querySelector('.session-item-primary-line')).toBe(preview);
    expect(preview?.classList.contains('is-expanded')).toBe(true);
    expect(preview?.getAttribute('role')).toBe('button');
    expect(preview?.getAttribute('tabindex')).toBe('0');
    expect(preview?.getAttribute('aria-expanded')).toBe('true');
    panel.destroy();
  });
});
