import { createSessionDraftMutationQueue } from './sessionDraftMutationQueue';
import type { SessionDraftRuntimeDependencies } from '../listeners/sessionDraftMessages';
import { assertAIChatImageAttachment } from '../../shared/attachments/aiChatImageBytes';
import {
  serializeBlobAttachmentContent,
  serializedAttachmentContentToBlob
} from '../../shared/attachments/clipAttachmentBinary';
import {
  createSessionDraftPageKey,
  DEFAULT_SESSION_DRAFT_TTL_MS
} from '../../shared/sessionDrafts';
import type { MessageSenderInfo } from '../../platform/interfaces/messaging';

const writes = createSessionDraftMutationQueue();
const cacheName = 'zendio-notebook-images-v1';
type DraftIndex = Pick<SessionDraftRuntimeDependencies['sessionDraftStore'], 'list'>;

export function pruneNotebookImages(drafts: DraftIndex) {
  return writes.run(async () => {
    if (typeof caches === 'undefined' || !(await caches.has(cacheName))) return;
    await removeExpiredImages(await caches.open(cacheName), drafts);
  });
}

async function removeExpiredImages(store: Cache, drafts: DraftIndex) {
  const retained = new Map<string, Set<string> | null>();
  for (const request of await store.keys()) {
    const previous = await store.match(request);
    if (!previous || Number(previous.headers.get('expires-at')) >= Date.now()) continue;
    const mode = previous.headers.get('note-mode');
    const source = previous.headers.get('note-source');
    if (source && (mode === 'reader' || mode === 'video')) {
      const page = mode + ':' + source;
      if (!retained.has(page)) {
        const result = await drafts.list({
          operation: 'list',
          mode,
          pageUrl: decodeURIComponent(source)
        });
        const ids = new Set<string>();
        if (result.outcome === 'listed') {
          for (const envelope of result.envelopes) {
            if (
              envelope.status !== 'active' &&
              (envelope.status !== 'restorable' || envelope.expiresAt <= Date.now())
            )
              continue;
            const note = envelope.payload.notebook;
            if (typeof note === 'string')
              for (const match of note.matchAll(/aiob-attachment:(ai-image-[a-f0-9]{64})/gu))
                if (match[1]) ids.add(match[1]);
          }
        }
        retained.set(page, result.outcome === 'listed' ? ids : null);
      }
      const id = new URL(request.url).pathname.split('/').pop();
      const used = retained.get(page);
      if (!id || !used || used.has(id)) continue;
    } else continue;
    await store.delete(request);
  }
}

// Cache Storage belongs to the extension worker. The page only retains a Markdown reference.
export async function handleNotebookImage(
  message: Record<string, unknown>,
  sender: MessageSenderInfo,
  drafts: DraftIndex
) {
  if (
    !sender.url ||
    sender.tabId === undefined ||
    (message.mode !== 'reader' && message.mode !== 'video') ||
    typeof message.id !== 'string' ||
    !/^ai-image-[a-f0-9]{64}$/u.test(message.id)
  ) {
    throw new Error('NOTEBOOK_IMAGE_REQUEST_INVALID');
  }
  const scope = createSessionDraftPageKey(
    message.mode === 'video' ? 'video' : 'reader',
    sender.url
  );
  const key = 'https://notebook.invalid/' + encodeURIComponent(scope) + '/' + message.id;
  const store = await caches.open(cacheName);
  if (message.operation === 'put') {
    const attachment = message.attachment;
    assertAIChatImageAttachment(attachment);
    if (message.id !== attachment.id) throw new Error('NOTEBOOK_IMAGE_ID_INVALID');
    const blob = serializedAttachmentContentToBlob(
      { kind: 'base64', binary: attachment.content },
      attachment.mimeType
    );
    const source = sender.url,
      mode = message.mode;
    await writes.run(async () => {
      await removeExpiredImages(store, drafts);
      await store.put(
        key,
        new Response(blob, {
          headers: {
            'content-type': attachment.mimeType,
            'file-name': attachment.fileName,
            'note-mode': mode,
            'note-source': encodeURIComponent(source),
            'expires-at': String(Date.now() + DEFAULT_SESSION_DRAFT_TTL_MS)
          }
        })
      );
    });
    return { saved: true };
  }
  if (message.operation !== 'get') throw new Error('NOTEBOOK_IMAGE_REQUEST_INVALID');
  const entry = await store.match(key);
  if (!entry) throw new Error('NOTEBOOK_IMAGE_MISSING');
  const blob = await entry.blob();
  return {
    id: message.id,
    fileName: entry.headers.get('file-name'),
    mimeType: blob.type,
    content: await serializeBlobAttachmentContent(blob)
  };
}
