import type { ClipperDialogResult } from '../../../src/content/clipper/components/dialog';
/* @vitest-environment jsdom */

import type { PageI18nController, Messages, I18nBinder } from '../../../src/i18n';
import type { StorageAreaService, StorageService } from '../../../src/platform/interfaces/storage';
import type { ClipperDialogDependencies } from '@content/clipper/components/dialogDependencies';
import { mergeOptions } from '@shared/config/optionsMerger';
import type { CompleteOptions } from '@shared/types/options';
import type { IOptionsRepository } from '@shared/repositories/IOptionsRepository';
import type { StyleAttachmentHandle } from '@ui/foundation/style-host';

import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { setWindowProp, asType } from '../../utils/typeHelpers';
import { MockClipRepository } from '../../utils/repositories';
import { getTestRestUrls } from '../../fixtures/configTestHelpers';

type I18nContextModule = typeof import('../../../src/content/i18n/context');
type StyleSheetManagerModule =
  typeof import('../../../src/content/clipper/shared/styleSheetManager');

const LOCAL_REST_URLS = getTestRestUrls('localhost');
const LOCAL_REST_BASE_URL = LOCAL_REST_URLS.baseUrl.replace(/\/$/, '');
const LOCAL_REST_HTTPS_URL = LOCAL_REST_URLS.httpsUrl.replace(/\/$/, '');
const LOCAL_REST_HTTP_URL = LOCAL_REST_URLS.httpUrl.replace(/\/$/, '');

const initializeStylesMock =
  vi.fn<
    (
      ...args: Parameters<StyleSheetManagerModule['clipperStyleSheetManager']['initialize']>
    ) => ReturnType<StyleSheetManagerModule['clipperStyleSheetManager']['initialize']>
  >();
const applyClipperStylesMock =
  vi.fn<
    (
      ...args: Parameters<StyleSheetManagerModule['clipperStyleSheetManager']['applyClipperStyles']>
    ) => ReturnType<StyleSheetManagerModule['clipperStyleSheetManager']['applyClipperStyles']>
  >();
const ensureContentI18nMock =
  vi.fn<
    (
      ...args: Parameters<I18nContextModule['ensureContentI18n']>
    ) => ReturnType<I18nContextModule['ensureContentI18n']>
  >();
const getContentI18nBinderMock =
  vi.fn<
    (
      ...args: Parameters<I18nContextModule['getContentI18nBinder']>
    ) => ReturnType<I18nContextModule['getContentI18nBinder']>
  >();
const getContentMessagesMock =
  vi.fn<
    (
      ...args: Parameters<I18nContextModule['getContentMessages']>
    ) => ReturnType<I18nContextModule['getContentMessages']>
  >();

vi.mock('../../../src/content/i18n/context', async (importOriginal) => ({
  ...(await importOriginal<I18nContextModule>()),
  ensureContentI18n: ensureContentI18nMock,
  getContentI18nBinder: getContentI18nBinderMock,
  getContentMessages: getContentMessagesMock
}));

vi.mock('../../../src/content/clipper/shared/styleSheetManager', () => ({
  clipperStyleSheetManager: {
    initialize: initializeStylesMock,
    applyClipperStyles: applyClipperStylesMock
  },
  supportsAdoptedStyleSheets: () => true
}));

const dialogMessages = {
  clipDialogTitle: 'Clip Selection',
  clipDialogInstructions:
    'Use Tab to move between controls. Press Alt + Arrow keys to reposition the dialog.',
  cancelButton: 'Cancel',
  clipButton: 'Save',
  commentLabel: 'Comment',
  commentPlaceholder: 'Add a note',
  openReaderButton: 'Open reader',
  addToReaderButton: 'Add to reader',
  openVideoModeButton: 'Enter video mode'
};

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));
const createDeferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};
type StyleAttachmentHandleMock = StyleAttachmentHandle & {
  dispose: ReturnType<typeof vi.fn<StyleAttachmentHandle['dispose']>>;
};
const styleAttachmentHandles: StyleAttachmentHandleMock[] = [];
const createStyleAttachmentHandleMock = (): StyleAttachmentHandleMock => ({
  ready: Promise.resolve({ status: 'ready' }),
  refresh: vi.fn<StyleAttachmentHandle['refresh']>(() => Promise.resolve({ status: 'ready' })),
  dispose: vi.fn<StyleAttachmentHandle['dispose']>()
});
const resetStyleAttachmentMocks = (): void => {
  styleAttachmentHandles.length = 0;
  applyClipperStylesMock.mockImplementation(() => {
    const handle = createStyleAttachmentHandleMock();
    styleAttachmentHandles.push(handle);
    return handle;
  });
};
const expectDialogResult = (
  result: ClipperDialogResult,
  expected: { action: string; comment: string }
) => {
  const { exportIdentity, ...response } = result;
  expect(response).toEqual({ ...expected, destination: { kind: 'downloads' } });
  if (expected.action === 'clip') {
    expect(exportIdentity?.operationId).toMatch(/^op_[a-z0-9]{6,24}$/u);
    expect(exportIdentity?.exportStartedAt).toBeTypeOf('number');
  } else {
    expect(exportIdentity).toBeUndefined();
  }
};
const getHost = () => document.getElementById('obsidian-clipper-dialog');
const getDialogRoot = () => {
  const host = getHost();
  if (!host) {
    return null;
  }
  return host.shadowRoot ?? host;
};
const getActiveElement = () => {
  const host = getHost();
  if (host?.shadowRoot) {
    return host.shadowRoot.activeElement ?? host.shadowRoot;
  }
  return document.activeElement;
};

const createStorageAreaStub = (): StorageAreaService => ({
  get: vi.fn(() => Promise.resolve(undefined)),
  set: vi.fn(() => Promise.resolve(undefined)),
  getMany: vi.fn(() => Promise.resolve({})),
  setMany: vi.fn(() => Promise.resolve(undefined)),
  remove: vi.fn(() => Promise.resolve(undefined)),
  clear: vi.fn(() => Promise.resolve(undefined)),
  watchKey: vi.fn(() => () => undefined),
  watchAll: vi.fn(() => () => undefined)
});

const createDialogDeps = (
  overrides: { keyboardShortcutsEnabled?: boolean } = {}
): Partial<ClipperDialogDependencies> => {
  const clipRepo = new MockClipRepository();
  if ('keyboardShortcutsEnabled' in overrides) {
    void clipRepo.setFragmentConfig({
      keyboardShortcutsEnabled: overrides.keyboardShortcutsEnabled as boolean
    });
  }
  const storage: StorageService = {
    local: createStorageAreaStub(),
    sync: createStorageAreaStub()
  };

  return {
    clipRepo,
    optionsRepository: {
      get: vi.fn(() =>
        Promise.resolve({
          rest: {
            rootDir: '',
            vault: 'Test Vault',
            baseUrl: '',
            apiKey: ''
          },
          vaultRouter: {
            defaultVaultId: 'default',
            vaults: [],
            rules: []
          }
        })
      ),
      onChange: vi.fn(() => () => undefined)
    } as unknown as ClipperDialogDependencies['optionsRepository'],
    storage,
    runtime: {
      getURL: vi.fn((path: string) => path)
    } as unknown as ClipperDialogDependencies['runtime'],
    errorHandler: {
      handle: vi.fn(() => Promise.resolve(undefined))
    } as unknown as ClipperDialogDependencies['errorHandler']
  };
};

function createVaultOptions(): CompleteOptions {
  return mergeOptions({
    rest: {
      vault: 'Default Vault',
      baseUrl: LOCAL_REST_BASE_URL,
      apiKey: 'test-token-123'
    },
    templates: {
      article: 'Articles/{{title}}.md',
      fragment: 'Fragments/{{title}}.md',
      reading: 'Readings/{{title}}.md',
      ai: 'AI/{{title}}.md'
    },
    domainMappings: {},
    vaultRouter: {
      defaultVaultId: 'default',
      vaults: [
        {
          id: 'default',
          name: 'Default Vault',
          vault: 'Default Vault',
          httpsUrl: LOCAL_REST_HTTPS_URL,
          httpUrl: LOCAL_REST_HTTP_URL,
          apiKey: 'test-token-123',
          enabled: true,
          isDefault: true
        },
        {
          id: 'research',
          name: 'Research Vault',
          vault: 'Research Vault',
          httpsUrl: 'https://localhost:27125',
          httpUrl: 'http://localhost:27122',
          apiKey: 'test-token-123',
          enabled: true
        }
      ],
      rules: []
    }
  });
}

beforeAll(() => {
  if (typeof window.PointerEvent === 'undefined') {
    class TestPointerEvent extends MouseEvent {
      constructor(type: string, init?: PointerEventInit) {
        super(type, init);
      }
    }
    setWindowProp('PointerEvent', asType<typeof PointerEvent>(TestPointerEvent));
  }
});

const manualPreviewKey: unknown = expect.stringMatching(/^manual:[a-f0-9]{64}$/u);

describe('ClipperDialog UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ensureContentI18nMock.mockResolvedValue(asType<PageI18nController>(undefined));
    getContentI18nBinderMock.mockReturnValue(null);
    getContentMessagesMock.mockResolvedValue(dialogMessages as Messages);
    initializeStylesMock.mockResolvedValue(undefined);
    resetStyleAttachmentMocks();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  it('resolves with trimmed comment on confirm and removes dialog', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const resultPromise = dialog.show('Hello world');
    await flushPromises();

    const host = getHost();
    const shadow = getDialogRoot();
    expect(host?.getAttribute('role')).toBe('dialog');
    expect(host?.getAttribute('aria-modal')).toBe('true');
    expect(shadow).not.toBeNull();
    expect(
      shadow?.querySelector<HTMLImageElement>('.surface-window-icon-image')?.getAttribute('src')
    ).toBe('icons/60x60/zendio_icon_clipt.png');

    const textarea = shadow?.querySelector<HTMLTextAreaElement>('#clipper-comment-input') ?? null;
    expect(textarea).not.toBeNull();
    if (!textarea) throw new Error('textarea missing');
    expect(getActiveElement()).toBe(textarea);
    expect(textarea.classList.contains('clipper-comment-textarea')).toBe(true);
    expect(textarea.hasAttribute('style')).toBe(false);

    textarea.value = '  note  ';
    const confirmBtn = shadow?.querySelector<HTMLButtonElement>('[data-action-id="clip"]');
    expect(confirmBtn).toBeTruthy();
    if (!confirmBtn) throw new Error('confirm button missing');
    confirmBtn.click();

    const result = await resultPromise;
    expectDialogResult(result, { action: 'clip', comment: 'note' });
    expect(document.getElementById('obsidian-clipper-dialog')).toBeNull();
  });

  it('disposes the replaced no-registry host and final host exactly once before removal', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const firstDialog = new ClipperDialog(createDialogDeps());
    void firstDialog.show('First selection');
    await flushPromises();

    const firstHost = getHost();
    const firstHandle = styleAttachmentHandles[0];
    if (!firstHost || !firstHandle) throw new Error('first mounted lifecycle missing');
    firstHandle.dispose.mockImplementation(() => expect(firstHost.isConnected).toBe(true));

    const secondDialog = new ClipperDialog(createDialogDeps());
    void secondDialog.show('Second selection');
    await flushPromises();

    const secondHost = getHost();
    const secondHandle = styleAttachmentHandles[1];
    if (!secondHost || !secondHandle) throw new Error('second mounted lifecycle missing');
    expect(secondHandle).not.toBe(firstHandle);
    expect(firstHandle.dispose).toHaveBeenCalledTimes(1);
    expect(firstHost.isConnected).toBe(false);
    expect(secondHandle.dispose).not.toHaveBeenCalled();
    secondHandle.dispose.mockImplementation(() => expect(secondHost.isConnected).toBe(true));

    secondDialog.destroy();
    secondDialog.destroy();
    firstDialog.destroy();

    expect(secondHandle.dispose).toHaveBeenCalledTimes(1);
    expect(firstHandle.dispose).toHaveBeenCalledTimes(1);
    expect(secondHost.isConnected).toBe(false);
  });

  it('does not mount or attach styles after destroy during pending style initialization', async () => {
    const styles = createDeferred();
    applyClipperStylesMock.mockImplementationOnce(() => {
      const handle = createStyleAttachmentHandleMock();
      Reflect.set(
        handle,
        'ready',
        styles.promise.then(() => ({ status: 'ready' as const }))
      );
      styleAttachmentHandles.push(handle);
      return handle;
    });
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const show = dialog.show('Pending selection');
    await vi.waitFor(() => expect(applyClipperStylesMock).toHaveBeenCalledTimes(1));
    dialog.destroy();
    styles.resolve();

    await expect(show).resolves.toEqual({ action: 'cancel', comment: '' });
    expect(styleAttachmentHandles[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(getHost()).toBeNull();
  });

  it('lets only the latest dialog mount after shared pending style initialization', async () => {
    const styles = createDeferred();
    applyClipperStylesMock.mockImplementation(() => {
      const handle = createStyleAttachmentHandleMock();
      Reflect.set(
        handle,
        'ready',
        styles.promise.then(() => ({ status: 'ready' as const }))
      );
      styleAttachmentHandles.push(handle);
      return handle;
    });
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const firstDialog = new ClipperDialog(createDialogDeps());
    const secondDialog = new ClipperDialog(createDialogDeps());

    const firstShow = firstDialog.show('First pending selection');
    await vi.waitFor(() => expect(applyClipperStylesMock).toHaveBeenCalledTimes(1));
    const secondShow = secondDialog.show('Second pending selection');
    await vi.waitFor(() => expect(applyClipperStylesMock).toHaveBeenCalledTimes(2));
    styles.resolve();

    await expect(firstShow).resolves.toEqual({ action: 'cancel', comment: '' });
    await vi.waitFor(() => expect(getHost()).not.toBeNull());
    const host = getHost();
    const handle = styleAttachmentHandles[1];
    if (!host || !handle) throw new Error('latest mounted lifecycle missing');
    expect(styleAttachmentHandles).toHaveLength(2);
    expect(styleAttachmentHandles[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.aiobClipperDialog).toBe('open');
    handle.dispose.mockImplementation(() => expect(host.isConnected).toBe(true));

    secondDialog.close();
    await expect(secondShow).resolves.toEqual({
      action: 'cancel',
      comment: '',
      destination: { kind: 'downloads' }
    });
    expect(handle.dispose).toHaveBeenCalledTimes(1);
    expect(host.isConnected).toBe(false);
  });

  it('resolves with cancelled status when overlay clicked', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const resultPromise = dialog.show('Selection');
    await flushPromises();

    const overlay = getDialogRoot()?.querySelector<HTMLElement>('.resource-modal-overlay');
    expect(overlay).toBeTruthy();
    if (!overlay) throw new Error('overlay missing');
    overlay.click();

    const result = await resultPromise;
    expectDialogResult(result, { action: 'cancel', comment: '' });
    expect(document.getElementById('obsidian-clipper-dialog')).toBeNull();
  });

  it('updates dialog position when dragged', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const promise = dialog.show('Another selection');
    await flushPromises();

    const shadow = getDialogRoot();
    const container = shadow?.querySelector<HTMLElement>('.resource-modal') ?? null;
    expect(container).not.toBeNull();
    if (!container) throw new Error('dialog container missing');

    const header = container.querySelector<HTMLElement>('.clipper-dialog-header');
    expect(header).not.toBeNull();
    if (!header) throw new Error('dialog header missing');

    const initialTransform = container.style.transform;

    header.dispatchEvent(new PointerEvent('pointerdown', { clientX: 200, clientY: 200 }));
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 230, clientY: 240 }));
    document.dispatchEvent(new PointerEvent('pointerup', {}));

    const transform = container.style.transform;
    expect(transform).toMatch(/translate\(/);
    expect(transform).not.toBe(initialTransform);

    // resolve pending promise to avoid dangling handlers
    const primaryButton = shadow?.querySelector<HTMLButtonElement>('[data-action-id="clip"]');
    if (primaryButton) {
      primaryButton.click();
      await promise;
    }
  });

  it('closes on Escape and restores previous focus', async () => {
    const focusTarget = document.createElement('button');
    document.body.appendChild(focusTarget);
    focusTarget.focus();

    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const resultPromise = dialog.show('Escape me');
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    const result = await resultPromise;
    expectDialogResult(result, { action: 'cancel', comment: '' });
    await flushPromises();
    expect(document.activeElement).toBe(focusTarget);
  });

  it('traps focus within the dialog when tabbing', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const promise = dialog.show('Focus sample');
    await flushPromises();

    const shadow = getDialogRoot();
    const shadowRoot = shadow instanceof ShadowRoot ? shadow : null;
    const textarea = shadow?.querySelector<HTMLTextAreaElement>('#clipper-comment-input') ?? null;
    expect(textarea).not.toBeNull();
    const confirmBtn = shadow?.querySelector<HTMLButtonElement>('[data-action-id="clip"]');
    expect(confirmBtn).toBeTruthy();
    confirmBtn?.focus();

    confirmBtn?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    );
    expect(shadowRoot?.activeElement).not.toBeNull();

    textarea?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(shadowRoot?.activeElement).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await promise;
  });

  it('supports keyboard repositioning with Alt + Arrow keys', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const promise = dialog.show('Keyboard move');
    await flushPromises();

    const container = getDialogRoot()?.querySelector<HTMLElement>('.resource-modal') ?? null;
    expect(container).not.toBeNull();
    if (!container) throw new Error('dialog container missing');

    const initialTransform = container.style.transform;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true }));
    const afterTransform = container.style.transform;
    expect(afterTransform).toMatch(/translate\(/);
    expect(afterTransform).not.toBe(initialTransform);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await promise;
  });

  it('keeps a newly inserted nested Vault selection explicit when another enabled Vault becomes default', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    let current = mergeOptions({
      vaultRouter: { defaultVaultId: 'default', vaults: [], rules: [] }
    });
    const listeners = new Set<(options: CompleteOptions) => void>();
    const optionsRepository: IOptionsRepository = {
      get: () => Promise.resolve(current),
      patch: () => Promise.resolve(current),
      replace: () => Promise.resolve(current),
      onChange: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }
    };
    const dialog = new ClipperDialog({ ...createDialogDeps(), optionsRepository });
    const resultPromise = dialog.show('Dynamic selection');
    await vi.waitFor(() => expect(getHost()).not.toBeNull());
    const root = getDialogRoot();
    if (!root) throw new Error('Clipper root missing');
    await vi.waitFor(() =>
      expect(root.querySelector('.export-destination-options')).not.toBeNull()
    );
    const vaultA = {
      id: 'vault-a',
      name: 'Vault A',
      vault: 'Vault A',
      enabled: true,
      localFolderId: 'folder-vault-a',
      localFolderName: 'Vault A',
      httpsUrl: LOCAL_REST_HTTPS_URL,
      httpUrl: LOCAL_REST_HTTP_URL,
      apiKey: ''
    };
    const vaultB = { ...vaultA, id: 'vault-b', name: 'Vault B', vault: 'Vault B' };
    const publish = (options: CompleteOptions): void => {
      current = options;
      listeners.forEach((listener) => listener(options));
    };
    publish(
      mergeOptions({ vaultRouter: { defaultVaultId: 'vault-a', vaults: [vaultA], rules: [] } })
    );
    await vi.waitFor(() =>
      expect(root.querySelector('[data-destination-id="vault:vault-a"]')).not.toBeNull()
    );
    const label = root.querySelector(
      '[data-destination-id="vault:vault-a"] .export-destination-option-label'
    );
    const menu = root.querySelector('.export-destination-menu');
    const comment = root.querySelector('textarea');
    if (
      !(label instanceof HTMLElement) ||
      !(menu instanceof HTMLDetailsElement) ||
      !(comment instanceof HTMLTextAreaElement)
    )
      throw new Error('Clipper controls missing');
    comment.value = 'Keep this comment';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    menu.open = true;
    label.click();
    await vi.waitFor(() => expect(menu.open).toBe(false));
    publish(
      mergeOptions({
        vaultRouter: { defaultVaultId: 'vault-b', vaults: [vaultA, vaultB], rules: [] }
      })
    );
    await vi.waitFor(() =>
      expect(root.querySelector('[data-destination-id="vault:vault-b"]')).not.toBeNull()
    );
    expect(root.querySelector('.export-destination-label')?.textContent).toBe('Vault A');
    const reader = root.querySelector('[data-action-id="reader"]');
    if (!(reader instanceof HTMLButtonElement)) throw new Error('Reader action missing');
    reader.click();
    const result = await resultPromise;
    expect(result).toEqual({
      action: 'reader',
      comment: 'Keep this comment',
      destination: {
        kind: 'vault',
        vaultId: 'vault-a',
        previewKey: manualPreviewKey
      }
    });
    expect(result.destinationSelectionIsExplicit).toBe(true);
  });

  it.each(['cancel', 'edit', 'double'])(
    'owns one pending confirmation and preserves the live comment on %s',
    async (mode) => {
      const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
      const deps = createDialogDeps();
      if (!deps.optionsRepository) throw new Error('Missing repository');
      const dialog = new ClipperDialog(deps);
      const result = dialog.show('Selection');
      await vi.waitFor(() => expect(getHost()).not.toBeNull());
      const root = getDialogRoot();
      const input = root?.querySelector('textarea');
      const submit = root?.querySelector<HTMLButtonElement>('[data-action-id="clip"]');
      if (!input || !submit) throw new Error('Missing controls');
      const gate = createDeferred();
      const get = vi.mocked(deps.optionsRepository.get);
      const options = await get();
      get.mockClear();
      get.mockImplementationOnce(async () => {
        await gate.promise;
        return options;
      });
      input.value = 'original';
      submit.click();
      expect(input.readOnly).toBe(true);
      submit.click();
      if (mode === 'edit') input.value = 'updated';
      if (mode === 'cancel') dialog.close();
      gate.resolve();
      await flushPromises();
      expect(get).toHaveBeenCalledOnce();
      if (mode === 'cancel') {
        expect((await result).action).toBe('cancel');
        return;
      }
      if (mode === 'edit') {
        expect(input.isConnected).toBe(true);
        expect(input.readOnly).toBe(false);
        submit.click();
      }
      expect((await result).comment).toBe(mode === 'edit' ? 'updated' : 'original');
    }
  );

  it('rebuilds empty choices on retry without sending or losing the comment', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const deps = createDialogDeps();
    if (!deps.optionsRepository) throw new Error('Missing repository');
    const get = vi.mocked(deps.optionsRepository.get);
    get.mockRejectedValue(new Error('temporary failure'));
    const result = new ClipperDialog(deps).show('Selection');
    await vi.waitFor(() => expect(getHost()).not.toBeNull());
    const root = getDialogRoot();
    const comment = root?.querySelector('textarea');
    const submit = root?.querySelector<HTMLButtonElement>('[data-action-id="clip"]');
    if (!root || !comment || !submit) throw new Error('Missing controls');
    expect(root.querySelector('[data-destination-id]')).toBeNull();
    comment.value = 'Retained';
    get.mockResolvedValue(createVaultOptions());
    submit.click();
    await vi.waitFor(() =>
      expect(root.querySelector('[data-destination-id="vault:research"]')).not.toBeNull()
    );
    expect(comment.value).toBe('Retained');
    expect(root.isConnected).toBe(true);
    expect(root.querySelector('.export-destination-option.is-selected')).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-destination-id="vault:research"]')?.click();
    await vi.waitFor(() =>
      expect(root.querySelector('.export-destination-option.is-selected')).not.toBeNull()
    );
    submit.click();
    await expect(result).resolves.toMatchObject({
      action: 'clip',
      comment: 'Retained',
      destination: { kind: 'vault', vaultId: 'research' }
    });
  });

  it('keeps a blocked clip and its comment open until a destination is selected', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const deps = createDialogDeps();
    const options = createVaultOptions();
    if (!deps.optionsRepository || !options.vaultRouter) throw new Error('Missing fixture');
    options.vaultRouter.rules = [
      {
        id: 'over-limit',
        type: 'url-pattern',
        pattern: 'a'.repeat(4097),
        enabled: true,
        priority: 1,
        vaultId: 'research'
      }
    ];
    vi.mocked(deps.optionsRepository.get).mockResolvedValue(options);
    const result = new ClipperDialog(deps).show('Selection');
    await vi.waitFor(() => expect(getHost()).not.toBeNull());
    const root = getDialogRoot();
    const submit = root?.querySelector<HTMLButtonElement>('[data-action-id="clip"]');
    const comment = root?.querySelector('textarea');
    const downloads = root?.querySelector<HTMLButtonElement>('[data-destination-id="downloads"]');
    if (!root || !submit || !comment || !downloads) throw new Error('Missing clipper controls');
    comment.value = 'Keep this comment';
    submit.click();
    expect(getHost()).not.toBeNull();
    expect(root.querySelector('details.export-destination-menu[open]')).not.toBeNull();
    downloads.click();
    await vi.waitFor(() =>
      expect(
        root
          .querySelector('.export-destination-option.is-selected')
          ?.getAttribute('data-destination-id')
      ).toBe('downloads')
    );
    submit.click();
    await expect(result).resolves.toMatchObject({
      action: 'clip',
      comment: 'Keep this comment',
      destination: { kind: 'downloads' }
    });
  });

  it('returns the selected destination when entering reader mode', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const deps = createDialogDeps();
    const optionsRepository = deps.optionsRepository;
    if (!optionsRepository) {
      throw new Error('options repository missing');
    }
    vi.mocked(optionsRepository.get).mockResolvedValue(createVaultOptions());
    const dialog = new ClipperDialog(deps);

    const promise = dialog.show('Reader destination');
    await vi.waitFor(() => expect(getHost()).not.toBeNull());

    const shadow = getDialogRoot();
    await vi.waitFor(() =>
      expect(
        shadow?.querySelector<HTMLButtonElement>(
          '.export-destination-option[data-destination-id="vault:research"]'
        )
      ).toBeTruthy()
    );
    const researchOption = shadow?.querySelector<HTMLButtonElement>(
      '.export-destination-option[data-destination-id="vault:research"]'
    );
    expect(researchOption).toBeTruthy();
    researchOption?.click();
    await flushPromises();

    shadow?.querySelector<HTMLButtonElement>('[data-action-id="reader"]')?.click();

    const result = await promise;
    expect(result).toEqual({
      action: 'reader',
      comment: '',
      destination: {
        kind: 'vault',
        vaultId: 'research',
        previewKey: manualPreviewKey
      }
    });
    expect(result.destinationSelectionIsExplicit).toBe(true);
  });

  it('marks the effective default destination as implicit when entering reader mode', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const promise = dialog.show('Implicit reader destination');
    await vi.waitFor(() => expect(getHost()).not.toBeNull());

    getDialogRoot()?.querySelector<HTMLButtonElement>('[data-action-id="reader"]')?.click();

    const result = await promise;
    expect(result).toEqual({
      action: 'reader',
      comment: '',
      destination: { kind: 'downloads' }
    });
    expect(result.destinationSelectionIsExplicit).toBe(false);
  });

  it('marks explicitly selected downloads as explicit when entering reader mode', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const deps = createDialogDeps();
    const optionsRepository = deps.optionsRepository;
    if (!optionsRepository) {
      throw new Error('options repository missing');
    }
    vi.mocked(optionsRepository.get).mockResolvedValue(createVaultOptions());
    const dialog = new ClipperDialog(deps);

    const promise = dialog.show('Explicit downloads destination');
    await vi.waitFor(() => expect(getHost()).not.toBeNull());

    const shadow = getDialogRoot();
    await vi.waitFor(() =>
      expect(
        shadow?.querySelector<HTMLButtonElement>(
          '.export-destination-option[data-destination-id="downloads"]'
        )
      ).toBeTruthy()
    );
    shadow
      ?.querySelector<HTMLButtonElement>(
        '.export-destination-option[data-destination-id="downloads"]'
      )
      ?.click();
    await flushPromises();

    shadow?.querySelector<HTMLButtonElement>('[data-action-id="reader"]')?.click();

    const result = await promise;
    expect(result).toEqual({
      action: 'reader',
      comment: '',
      destination: { kind: 'downloads' }
    });
    expect(result.destinationSelectionIsExplicit).toBe(true);
  });

  it('renders comment form with class-based styles only', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const promise = dialog.show('Styled selection');
    await flushPromises();

    const shadow = getDialogRoot();
    const form = shadow?.querySelector<HTMLElement>('.clipper-comment-form');
    expect(form).toBeTruthy();
    expect(form?.hasAttribute('style')).toBe(false);

    const label = form?.querySelector('.clipper-comment-label');
    const textarea = form?.querySelector('.clipper-comment-textarea');

    expect(form?.querySelector('.clipper-comment-preview')).toBeNull();
    expect(label).toBeNull();
    expect(textarea).toBeTruthy();
    expect(textarea?.getAttribute('aria-label')).toBe('Comment');

    expect(textarea?.hasAttribute('style')).toBe(false);

    const nestedStyles = form?.querySelectorAll('style');
    expect(nestedStyles?.length ?? 0).toBe(0);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await promise;
  });

  it('binds dialog text via i18n binder when available', async () => {
    const textHandles: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
    const attrHandles: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
    const binder = {
      bindText: vi.fn(() => {
        const handle = { dispose: vi.fn() };
        textHandles.push(handle);
        return handle;
      }),
      bindAttr: vi.fn(() => {
        const handle = { dispose: vi.fn() };
        attrHandles.push(handle);
        return handle;
      })
    };
    getContentI18nBinderMock.mockReturnValue(binder as unknown as I18nBinder);

    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const dialog = new ClipperDialog(createDialogDeps());

    const resultPromise = dialog.show('Localized');
    await flushPromises();

    expect(binder.bindText).toHaveBeenCalledWith(expect.any(HTMLElement), 'clipDialogTitle');
    expect(binder.bindText).toHaveBeenCalledWith(expect.any(HTMLElement), 'clipDialogInstructions');
    expect(binder.bindText).toHaveBeenCalledWith(expect.any(HTMLElement), 'clipButton');
    expect(binder.bindText).toHaveBeenCalledWith(expect.any(HTMLElement), 'openReaderButton');
    expect(binder.bindAttr).toHaveBeenCalledWith(
      expect.any(HTMLTextAreaElement),
      'aria-label',
      'commentLabel'
    );

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await resultPromise;

    for (const handle of [...textHandles, ...attrHandles]) {
      expect(handle.dispose).toHaveBeenCalled();
    }
  });
});

describe('ClipperDialog repository integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ensureContentI18nMock.mockResolvedValue(undefined as unknown as PageI18nController);
    getContentI18nBinderMock.mockReturnValue(null);
    getContentMessagesMock.mockResolvedValue(dialogMessages as unknown as Messages);
    initializeStylesMock.mockResolvedValue(undefined);
    resetStyleAttachmentMocks();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  it('subscribes to fragment config changes on show and unsubscribes on destroy', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const deps = createDialogDeps();
    if (!deps.clipRepo) {
      throw new Error('clipRepo missing');
    }
    const dialog = new ClipperDialog(deps);

    void dialog.show('Repo subscription');
    await flushPromises();

    const listeners = (deps.clipRepo as unknown as { listeners: Set<unknown> }).listeners;
    expect(listeners.size).toBe(1);

    dialog.destroy();
    expect(listeners.size).toBe(0);
  });

  it('updates internal shortcut state when fragment config changes', async () => {
    const { ClipperDialog } = await import('../../../src/content/clipper/components/dialog');
    const deps = createDialogDeps();
    if (!deps.clipRepo) {
      throw new Error('clipRepo missing');
    }
    await deps.clipRepo.setFragmentConfig({ keyboardShortcutsEnabled: false });

    const dialog = new ClipperDialog(deps);
    void dialog.show('Shortcut config');
    await flushPromises();

    const state = dialog as unknown as { keyboardShortcutsEnabled: boolean };
    expect(state.keyboardShortcutsEnabled).toBe(false);

    await deps.clipRepo.setFragmentConfig({ keyboardShortcutsEnabled: true });
    expect(state.keyboardShortcutsEnabled).toBe(true);

    dialog.destroy();
  });
});
