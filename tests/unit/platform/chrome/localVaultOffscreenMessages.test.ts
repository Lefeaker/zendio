import { describe, expect, it } from 'vitest';
import {
  isTrustedLocalVaultOffscreenSender,
  parseLocalVaultMessage,
  LOCAL_VAULT_WRITE_MESSAGE,
  LOCAL_VAULT_CANCEL_WRITE_MESSAGE
} from '../../../../src/platform/chrome/localVaultOffscreenMessages';

const runtimeId = 'extension-id';
const extensionOrigin = `chrome-extension://${runtimeId}`;

describe('isTrustedLocalVaultOffscreenSender', () => {
  it('accepts a same-extension service worker sender with matching id and no tab', () => {
    expect(isTrustedLocalVaultOffscreenSender({ id: runtimeId }, runtimeId, extensionOrigin)).toBe(
      true
    );
  });

  it('accepts a same-extension sender with extension url and origin evidence', () => {
    expect(
      isTrustedLocalVaultOffscreenSender(
        {
          id: runtimeId,
          origin: extensionOrigin,
          url: `${extensionOrigin}/offscreen/local-vault.html`
        },
        runtimeId,
        extensionOrigin
      )
    ).toBe(true);
  });

  it('accepts extension-origin evidence when runtime id is unavailable', () => {
    expect(
      isTrustedLocalVaultOffscreenSender(
        {
          origin: extensionOrigin,
          url: `${extensionOrigin}/offscreen/local-vault.html`
        },
        undefined,
        extensionOrigin
      )
    ).toBe(true);
  });

  it('rejects a sender with a different extension id', () => {
    expect(
      isTrustedLocalVaultOffscreenSender(
        { id: 'other-extension', origin: extensionOrigin },
        runtimeId,
        extensionOrigin
      )
    ).toBe(false);
  });

  it('rejects a content-script sender with a tab even when id matches', () => {
    expect(
      isTrustedLocalVaultOffscreenSender(
        { id: runtimeId, tab: { id: 1 }, origin: extensionOrigin },
        runtimeId,
        extensionOrigin
      )
    ).toBe(false);
  });

  it('rejects external url or origin evidence', () => {
    expect(
      isTrustedLocalVaultOffscreenSender(
        {
          id: runtimeId,
          origin: 'https://example.com',
          url: `${extensionOrigin}/offscreen/local-vault.html`
        },
        runtimeId,
        extensionOrigin
      )
    ).toBe(false);
    expect(
      isTrustedLocalVaultOffscreenSender(
        {
          id: runtimeId,
          origin: extensionOrigin,
          url: 'https://example.com/page'
        },
        runtimeId,
        extensionOrigin
      )
    ).toBe(false);
  });

  it('rejects missing runtime id without extension-origin evidence', () => {
    expect(isTrustedLocalVaultOffscreenSender({ id: runtimeId }, undefined, undefined)).toBe(false);
  });
});

describe('local write control validation', () => {
  const request = {
    type: LOCAL_VAULT_WRITE_MESSAGE,
    folderId: 'folder',
    filePath: 'note.md',
    contentType: 'text/markdown',
    content: { kind: 'text', text: 'note' }
  };
  it('preserves legacy internal requests and validates new bounded controls', () => {
    expect(parseLocalVaultMessage(request)).toEqual(request);
    const control = { requestId: 'valid-id', deadlineAt: 1234 };
    expect(parseLocalVaultMessage({ ...request, control })).toEqual({ ...request, control });
    expect(parseLocalVaultMessage({ type: LOCAL_VAULT_CANCEL_WRITE_MESSAGE, ...control })).toEqual({
      type: LOCAL_VAULT_CANCEL_WRITE_MESSAGE,
      ...control
    });
  });
  it.each([
    null,
    'invalid',
    {},
    { requestId: '', deadlineAt: 1 },
    { requestId: 'valid', deadlineAt: Infinity },
    { requestId: 'valid', deadlineAt: -1 }
  ])('rejects invalid controls without throwing: %j', (control) => {
    expect(parseLocalVaultMessage({ ...request, control })).toBeNull();
    expect(parseLocalVaultMessage(control)).toBeNull();
  });
});
