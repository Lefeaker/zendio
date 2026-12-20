/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMessage } from '../../../src/i18n';
import type { LocalVaultPermissionState } from '../../../src/platform/interfaces/fileSystemAccess';
import { SHOW_LOCAL_VAULT_PERMISSION_PROMPT } from '../../../src/shared/types/localVaultPermission';

const permissionFrameCssTextMock = vi.hoisted(
  () => ':root { color-scheme: light; }\n.permission-card { display: flex; }\n'
);

vi.mock('../../../src/content/runtime/local-vault-permission-frame.css?inline', () => ({
  default: permissionFrameCssTextMock
}));

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

async function loadPermissionMessages(language: string) {
  const { getMessagesForLanguage } = await import('../../../src/i18n');
  return getMessagesForLanguage(language);
}

async function loadPermissionFrameModule() {
  const module = await import('../../../src/content/runtime/localVaultPermissionFrame');
  await flushMicrotasks();
  return module;
}

async function waitForActionButton(action: string): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const button = document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
    if (button) {
      return button;
    }
    await flushMicrotasks();
  }
  throw new Error(`Expected local vault permission button to render: ${action}`);
}

describe('localVaultPermissionFrame', () => {
  beforeEach(() => {
    document.documentElement.lang = '';
    document.documentElement.dir = '';
    document.title = '';
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    window.history.replaceState(
      null,
      '',
      '/permission.html?folderId=folder-main&folderName=Main%20Vault&language=en'
    );
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('offers authorization alone when the vault has no REST connection', async () => {
    window.history.replaceState(null, '', '/permission.html?folderId=folder-main&allowsRest=false');
    const { mountLocalVaultPermissionFrame } = await loadPermissionFrameModule();
    mountLocalVaultPermissionFrame({
      document,
      window,
      permissionService: { ensurePermission: () => Promise.resolve('granted') },
      language: 'en'
    });
    await waitForActionButton('authorize');
    expect(document.querySelector('[data-action="rest-once"]')).toBeNull();
    expect(document.querySelector('[data-action="rest-always"]')).toBeNull();
  });

  it('uses the default permission adapter and reports a missing folder without a writer', async () => {
    const core = await import('../../../src/platform/chrome/localVaultCore');
    const ensure = vi.spyOn(core, 'ensureLocalVaultPermission').mockResolvedValue('missing');
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => undefined);
    await loadPermissionFrameModule();
    (await waitForActionButton('authorize')).click();
    await flushMicrotasks();
    expect(ensure).toHaveBeenCalledExactlyOnceWith('folder-main');
    expect(post).toHaveBeenCalledWith(
      {
        type: 'AIIOB_LOCAL_VAULT_PERMISSION_RESULT',
        response: { action: 'failed', permissionState: 'missing' }
      },
      '*'
    );
  });

  it('renders the runtime catalog offline without asking for the options schema', async () => {
    const assets = await import('../../../src/i18n/runtime/assets');
    const schema = vi.spyOn(assets, 'loadSchemaMessagesAsset');
    const locale = vi
      .spyOn(assets, 'loadRuntimeLocaleAsset')
      .mockRejectedValue(new Error('offline'));
    try {
      window.history.replaceState(null, '', '/permission.html?folderId=folder-main&language=ar');
      await loadPermissionFrameModule();
      await waitForActionButton('authorize');
      expect(locale).toHaveBeenCalled();
      expect(schema).not.toHaveBeenCalled();
      expect(document.documentElement.dir).toBe('rtl');
      expect(document.title).toBe('Zendio Local Vault Permission');
    } finally {
      locale.mockRestore();
      schema.mockRestore();
    }
  });

  it('renders zh-CN catalog copy, updates metadata, and posts granted results', async () => {
    const messages = await loadPermissionMessages('zh-CN');
    const postMessage = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => undefined);
    const permissionService = {
      ensurePermission: vi.fn<() => Promise<LocalVaultPermissionState>>(() =>
        Promise.resolve('granted')
      )
    };
    window.history.replaceState(
      null,
      '',
      '/permission.html?folderId=folder-main&folderName=Main%20Vault&language=zh-CN'
    );
    const { mountLocalVaultPermissionFrame } = await loadPermissionFrameModule();

    mountLocalVaultPermissionFrame({
      document,
      window,
      permissionService,
      language: 'zh-CN'
    });
    await flushMicrotasks();

    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe(messages.localVaultPermissionTitle);
    expect(document.querySelector('h1')?.textContent).toBe(messages.localVaultPermissionFrameTitle);
    expect(document.querySelector<HTMLElement>('[data-role="description"]')?.textContent).toBe(
      formatMessage(messages.localVaultPermissionDescription, { folderName: 'Main Vault' }, 'zh-CN')
    );
    expect(document.querySelector<HTMLElement>('[data-role="reconfirm"]')?.textContent).toBe(
      messages.localVaultPermissionChromeReconfirm
    );
    expect(
      document.querySelector<HTMLButtonElement>('[data-action="authorize"]')?.textContent
    ).toBe(messages.localVaultPermissionAuthorizeButton);
    expect(
      document.querySelector<HTMLButtonElement>('[data-action="rest-once"]')?.textContent
    ).toBe(messages.localVaultPermissionUseRestOnceButton);
    expect(
      document.querySelector<HTMLButtonElement>('[data-action="rest-always"]')?.textContent
    ).toBe(messages.localVaultPermissionUseRestAlwaysButton);

    document.querySelector<HTMLButtonElement>('[data-action="authorize"]')?.click();
    await flushMicrotasks();

    expect(permissionService.ensurePermission).toHaveBeenCalledWith('folder-main');
    expect(document.querySelector<HTMLElement>('[data-role="status"]')?.textContent).toBe(
      messages.localVaultPermissionOpeningStatus
    );
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'AIIOB_LOCAL_VAULT_PERMISSION_RESULT',
        response: { action: 'granted', permissionState: 'granted' }
      },
      '*'
    );
  });

  it('constructs the permission surface without assigning string HTML', async () => {
    const innerHtmlSetter = vi.spyOn(Element.prototype, 'innerHTML', 'set');
    const { mountLocalVaultPermissionFrame } = await loadPermissionFrameModule();

    mountLocalVaultPermissionFrame({
      document,
      window,
      permissionService: { ensurePermission: vi.fn().mockResolvedValue('granted') }
    });
    await flushMicrotasks();

    expect(document.querySelector('main.permission-card')).not.toBeNull();
    expect(document.querySelectorAll('[data-action]')).toHaveLength(3);
    expect(innerHtmlSetter).not.toHaveBeenCalled();
  });

  it('installs the imported frame CSS exactly once with the stable style id', async () => {
    const { mountLocalVaultPermissionFrame } = await loadPermissionFrameModule();
    const options = {
      document,
      window,
      permissionService: { ensurePermission: vi.fn().mockResolvedValue('granted') }
    };

    mountLocalVaultPermissionFrame(options);
    mountLocalVaultPermissionFrame(options);

    const styles = document.querySelectorAll('#aiob-local-vault-permission-frame-style');
    expect(styles).toHaveLength(1);
    expect(styles[0]?.textContent).toBe(permissionFrameCssTextMock);
  });

  it('renders English copy without CJK and uses the localized folder fallback', async () => {
    const messages = await loadPermissionMessages('en');
    const permissionService = {
      ensurePermission: vi.fn<() => Promise<LocalVaultPermissionState>>(() =>
        Promise.resolve('prompt')
      )
    };
    window.history.replaceState(null, '', '/permission.html?folderId=folder-main&language=en');
    const { mountLocalVaultPermissionFrame } = await loadPermissionFrameModule();

    mountLocalVaultPermissionFrame({
      document,
      window,
      permissionService,
      language: 'en'
    });
    await flushMicrotasks();

    const bodyText = document.body.textContent ?? '';
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe(messages.localVaultPermissionTitle);
    expect(bodyText).toContain(messages.localVaultPermissionFolderFallback);
    expect(bodyText).toContain(messages.localVaultPermissionUseRestAlwaysButton);
    expect(bodyText).not.toMatch(/\p{Script=Han}/u);
  });

  it('preserves REST fallback message contract for manual fallback buttons', async () => {
    const postMessage = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => undefined);
    const permissionService = {
      ensurePermission: vi.fn<() => Promise<LocalVaultPermissionState>>(() =>
        Promise.resolve('prompt')
      )
    };
    const { mountLocalVaultPermissionFrame } = await loadPermissionFrameModule();

    mountLocalVaultPermissionFrame({
      document,
      window,
      permissionService
    });
    const restAlways = await waitForActionButton('rest-always');
    restAlways.click();

    expect(permissionService.ensurePermission).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'AIIOB_LOCAL_VAULT_PERMISSION_RESULT',
        response: { action: 'use-rest', permissionState: 'denied', persistRest: true }
      },
      '*'
    );
  });

  it('localizes the iframe title and passes the resolved language to the permission page', async () => {
    const messages = await loadPermissionMessages('zh-CN');
    const { createLocalVaultPermissionPrompt } =
      await import('../../../src/content/runtime/localVaultPermissionPrompt');

    const prompt = createLocalVaultPermissionPrompt({
      document,
      window,
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`
      },
      resolveLocalization: async () => ({
        language: 'zh-CN',
        title: messages.localVaultPermissionTitle
      })
    });

    const pendingResult = prompt.request({
      type: SHOW_LOCAL_VAULT_PERMISSION_PROMPT,
      folderId: 'folder-main',
      folderName: 'Main Vault'
    });
    await flushMicrotasks();

    const frame = document.querySelector<HTMLIFrameElement>('iframe');
    expect(frame).not.toBeNull();
    expect(frame?.title).toBe(messages.localVaultPermissionTitle);
    if (!frame) {
      throw new Error('Expected the permission prompt iframe to be rendered.');
    }
    expect(new URL(frame.src).searchParams.get('language')).toBe('zh-CN');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await expect(pendingResult).resolves.toEqual({ action: 'cancelled' });
  });
});
