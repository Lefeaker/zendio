import { afterEach, expect, it, vi } from 'vitest';
import {
  handleNotebookImage,
  pruneNotebookImages
} from '../../../src/background/services/notebookImageCache';
import { DEFAULT_SESSION_DRAFT_TTL_MS } from '../../../src/shared/sessionDrafts';
import { buildReaderSessionDraftEnvelope } from '../../../src/content/reader/sessionDraftPayload';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('retains clipboard bytes used by a renewed draft and prunes them after the draft is gone', async () => {
  const entries = new Map<string, Response>();
  vi.stubGlobal('caches', {
    has: () => Promise.resolve(true),
    open: () =>
      Promise.resolve({
        keys: () => Promise.resolve(Array.from(entries.keys(), (key) => new Request(key))),
        match: (request: Request | string) =>
          Promise.resolve(
            entries.get(typeof request === 'string' ? request : request.url)?.clone()
          ),
        put: (key: string, response: Response) => {
          entries.set(key, response);
          return Promise.resolve();
        },
        delete: (request: Request) => Promise.resolve(entries.delete(request.url))
      })
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  const first = { tabId: 1, url: 'https://example.org/article' };
  const other = { tabId: 2, url: 'https://example.org/video' };
  const id = 'ai-image-' + 'a'.repeat(64);
  const put = {
    type: 'ZENDIO_NOTEBOOK_IMAGE',
    operation: 'put',
    mode: 'reader',
    id,
    attachment: {
      id,
      fileName: id + '.png',
      mimeType: 'image/png',
      content: { encoding: 'base64', data: 'AQID', byteLength: 3 }
    }
  };
  const get = { operation: 'get', mode: 'reader', id };
  const draft = buildReaderSessionDraftEnvelope({
    draftId: 'reader',
    pageUrl: first.url,
    pageTitle: 'Page',
    createdAt: Date.now(),
    status: 'restorable',
    highlights: [],
    commentDrafts: {},
    notebook: '![image](aiob-attachment:' + id + ')'
  });
  if (!draft) throw new Error('Missing test draft');
  const drafts = { list: vi.fn().mockResolvedValue({ outcome: 'listed', envelopes: [draft] }) };
  await handleNotebookImage(put, first, drafts);
  await expect(handleNotebookImage(get, other, drafts)).rejects.toThrow('NOTEBOOK_IMAGE_MISSING');
  vi.setSystemTime(Date.now() + DEFAULT_SESSION_DRAFT_TTL_MS + 1);
  draft.expiresAt = Date.now() + DEFAULT_SESSION_DRAFT_TTL_MS;
  await handleNotebookImage(put, other, drafts);
  expect(await handleNotebookImage(get, first, drafts)).toMatchObject({
    content: put.attachment.content
  });
  drafts.list.mockResolvedValue({ outcome: 'recovery_failed' });
  await pruneNotebookImages(drafts);
  await expect(handleNotebookImage(get, first, drafts)).resolves.toMatchObject({ id });
  vi.setSystemTime(draft.expiresAt + 1);
  drafts.list.mockResolvedValue({ outcome: 'listed', envelopes: [draft] });
  await pruneNotebookImages(drafts);
  await expect(handleNotebookImage(get, first, drafts)).rejects.toThrow('NOTEBOOK_IMAGE_MISSING');
});
