import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { resolveAIChatImageSourceDocument } from '../../../src/background/services/aiChatImageSourceDocument';
import { fetchAIChatImage } from '../../../src/background/application/aiChatImageFetch';
import { createAIChatImageLoader } from '../../../src/content/extractors/aiChatImageResource';
import {
  AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY,
  getAIChatImageDocumentToken
} from '../../../src/shared/attachments/aiChatImageDocument';
import type { ScriptingService } from '../../../src/platform/interfaces/scripting';
import { imageBytes, imageSample } from '../shared/aiChatImageTestSamples';

const url = 'https://grok.com/c/synthetic';
const owner = { id: 'extension-id', tabId: 1, frameId: 2, url };
const documentToken = getAIChatImageDocumentToken();
const snapshot = { url, documentToken };

describe('AI image source document scripting boundary', () => {
  it('keeps one immutable token in the isolated document realm', () => {
    expect(getAIChatImageDocumentToken()).toBe(documentToken);
    expect(Object.getOwnPropertyDescriptor(globalThis, AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY)).toEqual({
      value: documentToken,
      enumerable: false,
      writable: false,
      configurable: false
    });
  });

  it('targets a legacy sender frame in the isolated world', async () => {
    const executeScript = vi
      .fn<ScriptingService['executeScript']>()
      .mockResolvedValue([{ frameId: 2, result: snapshot }]);
    expect(await resolveAIChatImageSourceDocument({ executeScript }, owner)).toEqual({
      ...snapshot,
      tabId: 1,
      frameId: 2
    });
    expect(executeScript).toHaveBeenCalledOnce();
    expect(executeScript.mock.calls[0]?.[0]).toMatchObject({
      target: { tabId: 1, frameIds: [2] },
      world: 'ISOLATED',
      args: [AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY]
    });
  });

  it('serializes the probe without closures and observes document replacement', async () => {
    const executeScript = vi.fn<ScriptingService['executeScript']>().mockResolvedValue([]);
    await resolveAIChatImageSourceDocument({ executeScript }, owner);
    const injection = executeScript.mock.calls[0]?.[0];
    if (!injection || !('func' in injection)) throw new Error('Expected document probe');
    const script = `(${injection.func.toString()})(${JSON.stringify(AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY)})`;
    expect(
      runInNewContext(script, {
        location: { href: url },
        [AI_CHAT_IMAGE_DOCUMENT_TOKEN_KEY]: documentToken
      })
    ).toEqual(snapshot);
    expect(runInNewContext(script, { location: { href: url } })).toEqual({ url });
  });

  it('retains native document targeting even when a token is available', async () => {
    const executeScript = vi
      .fn<ScriptingService['executeScript']>()
      .mockResolvedValue([{ frameId: 2, documentId: 'native', result: snapshot }]);
    await expect(
      resolveAIChatImageSourceDocument({ executeScript }, { ...owner, documentId: 'native' })
    ).resolves.toMatchObject({ documentId: 'native' });
    expect(executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: { tabId: 1, documentIds: ['native'] } })
    );
    executeScript.mockResolvedValue([{ frameId: 2, documentId: 'replacement', result: snapshot }]);
    await expect(
      resolveAIChatImageSourceDocument({ executeScript }, { ...owner, documentId: 'native' })
    ).resolves.toBeUndefined();
  });

  it('does not trust a different frame or malformed scripting result', async () => {
    const executeScript = vi
      .fn<ScriptingService['executeScript']>()
      .mockResolvedValue([{ frameId: 1, result: snapshot }]);
    await expect(
      resolveAIChatImageSourceDocument({ executeScript }, owner)
    ).resolves.toBeUndefined();
    executeScript.mockResolvedValue([{ frameId: 2, result: url }]);
    await expect(
      resolveAIChatImageSourceDocument({ executeScript }, owner)
    ).resolves.toBeUndefined();
  });

  it('composes the real loader, background policy and legacy scripting resolver', async () => {
    const gif = imageSample('gif');
    const executeScript = vi
      .fn<ScriptingService['executeScript']>()
      .mockResolvedValue([{ frameId: 2, result: snapshot }]);
    const network = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          new Response(imageBytes(gif.base64), { headers: { 'content-type': gif.mimeType } })
        )
      );
    const loader = createAIChatImageLoader({
      fetch: () => Promise.reject(new TypeError('CORS')),
      sendBackground: (request) =>
        fetchAIChatImage(request, owner, {
          extensionId: owner.id,
          resolveSourceDocument: (sender) =>
            resolveAIChatImageSourceDocument({ executeScript }, sender),
          fetch: network
        })
    });
    expect(
      (await loader('https://assets.grok.com/image.gif', url, 'grok', new AbortController().signal))
        .content.data
    ).toBe(gif.base64);
    expect(network).toHaveBeenCalledOnce();
    expect(executeScript).toHaveBeenCalledTimes(2);
  });
});
