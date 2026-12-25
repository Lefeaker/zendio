import { describe, expect, it, vi } from 'vitest';

import { createMemoryStorageArea } from '@platform/preview/memoryStorage';
import { buildReaderSessionDraftEnvelope } from '@content/reader/sessionDraftPayload';
import {
  buildVideoSessionDraftPayload,
  createVideoSessionDraftEnvelope
} from '@content/video/sessionDrafts';
import { handleSessionDraftMessage } from '../../../../src/background/listeners/sessionDraftMessages';
import { createSessionDraftStore } from '../../../../src/background/services/sessionDraftStore';
import { createSessionDraftRepository } from '../../../../src/content/sessionDrafts/sessionDraftRepository';
import {
  createSessionDraftPageKey,
  createSessionDraftStorageKey,
  normalizeSessionDraftStoredValue,
  SESSION_DRAFT_INDEX_KEY,
  SESSION_DRAFT_LEASE_DURATION_MS,
  SESSION_DRAFT_MAX_ENVELOPE_BYTES,
  measureSessionDraftValueBytes,
  SESSION_DRAFT_RUNTIME_MESSAGE_TYPE,
  SessionDraftRuntimeMessageSchema,
  SessionDraftPayloadSchema,
  type SessionDraftClientEnvelope,
  type SessionDraftEnvelope,
  type SessionDraftRequest
} from '../../../../src/shared/sessionDrafts';
import type { RuntimeMessageSender } from '../../../../src/platform/interfaces/runtime';
import { asType } from '../../../utils/typeHelpers';

type RuntimeMessage = Parameters<RuntimeMessageSender>[0];

const pageUrl = 'https://example.com/article';
const key = createSessionDraftStorageKey({
  mode: 'reader',
  pageKey: createSessionDraftPageKey('reader', pageUrl),
  draftId: 'draft-1'
});

describe('session draft message repository', () => {
  it('sends strict operation envelopes and validates the operation result', async () => {
    const sender = asType<RuntimeMessageSender>(
      vi.fn(() => Promise.resolve({ outcome: 'missing' }))
    );
    const repository = createSessionDraftRepository(sender);
    await expect(repository.readExact({ operation: 'readExact', key })).resolves.toEqual({
      outcome: 'missing'
    });
    expect(sender).toHaveBeenCalledWith({
      type: SESSION_DRAFT_RUNTIME_MESSAGE_TYPE,
      request: { operation: 'readExact', key }
    });
  });

  it('rejects the reserved transport marker before domain parsing', async () => {
    const repository = createSessionDraftRepository(
      asType<RuntimeMessageSender>(() =>
        Promise.resolve({ __zendioTransportError: { code: 'MESSAGE_LISTENER_FAILED' } })
      )
    );
    await expect(repository.readExact({ operation: 'readExact', key })).rejects.toThrow(
      'SESSION_DRAFT_TRANSPORT_REJECTED'
    );
  });

  it('rejects malformed operation responses instead of widening outcomes', async () => {
    const repository = createSessionDraftRepository(
      asType<RuntimeMessageSender>(() => Promise.resolve({ outcome: 'missing', unexpected: true }))
    );
    await expect(repository.readExact({ operation: 'readExact', key })).rejects.toThrow(
      'SESSION_DRAFT_RESPONSE_INVALID'
    );
  });

  it('replays the same primary and release requests after a lost release response', async () => {
    const requests: SessionDraftRequest[] = [];
    let loseReleaseResponse = true;
    const activeEnvelope: SessionDraftEnvelope = {
      schemaVersion: 2,
      draftId: 'draft-1',
      mode: 'reader',
      pageKey: createSessionDraftPageKey('reader', pageUrl),
      pageUrl,
      pageTitle: 'Article',
      createdAt: 1,
      updatedAt: 2,
      expiresAt: 1_000,
      status: 'active',
      revision: 1,
      lease: {
        leaseId: 'lease-1',
        owner: { tabId: 9, frameId: 0 },
        renewedAt: 2,
        leaseExpiresAt: 2 + SESSION_DRAFT_LEASE_DURATION_MS
      },
      payload: { commentDrafts: { item: 'first' } }
    };
    const sender = asType<RuntimeMessageSender>((message: RuntimeMessage) => {
      const request = SessionDraftRuntimeMessageSchema.parse(message).request;
      requests.push(request);
      if (request.operation === 'save') {
        return Promise.resolve({ outcome: 'saved', revision: 1, envelope: activeEnvelope });
      }
      if (request.operation === 'releaseLease') {
        if (loseReleaseResponse) {
          loseReleaseResponse = false;
          return Promise.reject(new Error('release response lost'));
        }
        const releasedEnvelope: Record<string, unknown> = { ...activeEnvelope };
        Reflect.deleteProperty(releasedEnvelope, 'lease');
        return Promise.resolve({
          outcome: 'released',
          revision: 2,
          envelope: { ...releasedEnvelope, status: 'restorable', revision: 2 }
        });
      }
      return Promise.reject(new Error(`Unexpected operation: ${request.operation}`));
    });
    const repository = createSessionDraftRepository(sender);
    const firstDraft: SessionDraftClientEnvelope = {
      ...activeEnvelope,
      status: 'restorable',
      payload: { commentDrafts: { item: 'first' } }
    };
    const changedDraft: SessionDraftClientEnvelope = {
      ...firstDraft,
      updatedAt: 3,
      payload: { commentDrafts: { item: 'changed' } }
    };

    await expect(repository.save(firstDraft)).rejects.toThrow('release response lost');
    await expect(repository.save(changedDraft)).resolves.toMatchObject({
      status: 'restorable',
      revision: 2
    });

    const primaryRequests = requests.filter((request) => request.operation === 'save');
    const releaseRequests = requests.filter((request) => request.operation === 'releaseLease');
    expect(primaryRequests).toHaveLength(2);
    expect(primaryRequests[1]).toEqual(primaryRequests[0]);
    expect(primaryRequests[0]).toMatchObject({
      draft: { payload: { commentDrafts: { item: 'first' } } }
    });
    expect(releaseRequests).toHaveLength(2);
    expect(releaseRequests[1]).toEqual(releaseRequests[0]);
  });

  it('adopts a handed-off claim before the first controller save', async () => {
    const requests: SessionDraftRequest[] = [];
    const claimed: SessionDraftEnvelope = {
      schemaVersion: 2,
      draftId: 'claimed-draft',
      mode: 'reader',
      pageKey: createSessionDraftPageKey('reader', pageUrl),
      pageUrl,
      pageTitle: 'Claimed article',
      createdAt: 1,
      updatedAt: 2,
      expiresAt: 1_000,
      status: 'active',
      revision: 4,
      lease: {
        leaseId: 'claimed-lease',
        owner: { tabId: 9, frameId: 0 },
        renewedAt: 2,
        leaseExpiresAt: 2 + SESSION_DRAFT_LEASE_DURATION_MS
      },
      payload: { commentDrafts: { item: 'claimed' } }
    };
    const repository = createSessionDraftRepository(
      asType<RuntimeMessageSender>((message: RuntimeMessage) => {
        const request = SessionDraftRuntimeMessageSchema.parse(message).request;
        requests.push(request);
        return Promise.resolve({
          outcome: 'saved',
          revision: 5,
          envelope: {
            ...claimed,
            revision: 5,
            payload: { commentDrafts: { item: 'updated' } }
          }
        });
      })
    );
    repository.adoptClaimed(claimed);

    await repository.save(
      {
        ...claimed,
        payload: { commentDrafts: { item: 'updated' } }
      },
      { requestId: 'save-after-handoff' }
    );

    expect(requests[0]).toMatchObject({
      operation: 'save',
      expectedRevision: 4,
      leaseId: 'claimed-lease',
      draft: { payload: { commentDrafts: { item: 'updated' } } }
    });
  });

  it('can continue editing after a live draft has been evicted and recreated at revision one', async () => {
    const draft: SessionDraftEnvelope = {
      schemaVersion: 2,
      draftId: 'draft-1',
      mode: 'reader',
      pageKey: createSessionDraftPageKey('reader', pageUrl),
      pageUrl,
      pageTitle: 'Title',
      createdAt: 1,
      updatedAt: 2,
      expiresAt: 1000,
      status: 'active',
      revision: 6,
      lease: {
        leaseId: 'old',
        owner: { tabId: 1, frameId: 0 },
        renewedAt: 2,
        leaseExpiresAt: 2 + SESSION_DRAFT_LEASE_DURATION_MS
      },
      payload: { commentDrafts: { a: 'old' } }
    };
    const requests: SessionDraftRequest[] = [];
    const repository = createSessionDraftRepository(
      asType<RuntimeMessageSender>((message: RuntimeMessage) => {
        const request = SessionDraftRuntimeMessageSchema.parse(message).request;
        requests.push(request);
        if (requests.length === 1)
          return Promise.resolve({ outcome: 'conflict', code: 'DRAFT_NOT_FOUND' });
        const revision = requests.length - 1;
        return Promise.resolve({
          outcome: 'saved',
          revision,
          envelope: { ...draft, revision, lease: { ...draft.lease, leaseId: 'new' } }
        });
      })
    );
    repository.adoptClaimed(draft);
    await repository.save(draft);
    await repository.save(draft);
    expect(requests).toHaveLength(3);
    expect(requests[1]).toMatchObject({ expectedRevision: null });
    expect(requests[1]).not.toHaveProperty('leaseId');
    expect(requests[2]).toMatchObject({ expectedRevision: 1, leaseId: 'new' });
  });

  it('replays the same primary and finalize requests after a lost finalize response', async () => {
    const requests: SessionDraftRequest[] = [];
    let loseFinalizeResponse = true;
    const active: SessionDraftEnvelope = {
      schemaVersion: 2,
      draftId: 'terminal-draft',
      mode: 'reader',
      pageKey: createSessionDraftPageKey('reader', pageUrl),
      pageUrl,
      pageTitle: 'Terminal article',
      createdAt: 1,
      updatedAt: 2,
      expiresAt: 1_000,
      status: 'active',
      revision: 1,
      lease: {
        leaseId: 'terminal-lease',
        owner: { tabId: 9, frameId: 0 },
        renewedAt: 2,
        leaseExpiresAt: 2 + SESSION_DRAFT_LEASE_DURATION_MS
      },
      payload: { commentDrafts: { item: 'first' } }
    };
    const repository = createSessionDraftRepository(
      asType<RuntimeMessageSender>((message: RuntimeMessage) => {
        const request = SessionDraftRuntimeMessageSchema.parse(message).request;
        requests.push(request);
        if (request.operation === 'save') {
          return Promise.resolve({ outcome: 'saved', revision: 1, envelope: active });
        }
        if (request.operation === 'finalizeExact') {
          if (loseFinalizeResponse) {
            loseFinalizeResponse = false;
            return Promise.reject(new Error('finalize response lost'));
          }
          return Promise.resolve({
            outcome: 'finalized',
            revision: 2,
            envelope: { ...active, status: 'discarded', revision: 2 }
          });
        }
        return Promise.reject(new Error(`Unexpected operation: ${request.operation}`));
      })
    );
    const firstDraft: SessionDraftClientEnvelope = { ...active, status: 'discarded' };
    const changedDraft: SessionDraftClientEnvelope = {
      ...firstDraft,
      status: 'exported',
      payload: { commentDrafts: { item: 'changed' } }
    };

    await expect(repository.save(firstDraft)).rejects.toThrow('finalize response lost');
    await expect(repository.save(changedDraft)).resolves.toMatchObject({
      status: 'discarded',
      revision: 2
    });

    const saves = requests.filter((request) => request.operation === 'save');
    const finalizes = requests.filter((request) => request.operation === 'finalizeExact');
    expect(saves[1]).toEqual(saves[0]);
    expect(finalizes[1]).toEqual(finalizes[0]);
    expect(finalizes[0]).toMatchObject({ status: 'discarded' });
  });
});

it.each([-1, 0, 1])(
  'uses a single archive when the notebook alone crosses the byte target (offset %i)',
  async (offset) => {
    const { packLargeComments, unpackLargeComments } =
      await import('@shared/sessionDrafts/largeComments');
    const target = SESSION_DRAFT_MAX_ENVELOPE_BYTES - 8192;
    const prefix = '超'.repeat(170000);
    const padding = target + offset - measureSessionDraftValueBytes({ notebook: prefix });
    const data = { notebook: prefix + 'x'.repeat(padding) };
    const streams = vi.spyOn(Blob.prototype, 'stream');
    try {
      const packed = await packLargeComments(data);
      if (offset < 0) {
        expect(packed).toBe(data);
        expect(streams).not.toHaveBeenCalled();
        return;
      }
      expect(packed.compressedComments).toMatch(/^u:/u);
      expect(packed.notebook).toBeUndefined();
      expect(measureSessionDraftValueBytes(packed)).toBeLessThan(target);
      expect(streams).toHaveBeenCalledTimes(1);
      expect(await unpackLargeComments(packed)).toEqual(data);
    } finally {
      streams.mockRestore();
    }
  }
);

it('keeps attachment links visible even over budget and rejects a damaged archive reference', async () => {
  const { packLargeComments, unpackLargeComments } =
    await import('@shared/sessionDrafts/largeComments');
  const data = {
    notebook: '![image](aiob-attachment:image-1)' + '超'.repeat(180000),
    commentDrafts: { item: 'a'.repeat(8192) }
  };
  const packed = await packLargeComments(data);
  expect(packed.notebook).toBe(data.notebook);
  expect(measureSessionDraftValueBytes(packed)).toBeGreaterThan(SESSION_DRAFT_MAX_ENVELOPE_BYTES);
  expect(await unpackLargeComments(packed)).toEqual(data);
  await expect(unpackLargeComments({ ...packed, commentDrafts: { item: '@9' } })).rejects.toThrow(
    'INVALID_COMMENT_REFERENCE'
  );
});

it('round-trips large comments separately from screenshot metadata, notebook text and pending edits', async () => {
  const { packLargeComments, unpackLargeComments } =
    await import('@shared/sessionDrafts/largeComments');
  const text = '海浪🌊'.repeat(75000);
  const data = {
    captures: [
      { id: 'one', comment: text },
      { id: 'two', comment: '@0' }
    ],
    commentDrafts: { one: text + 'end' },
    notebook: 'user markdown'
  };
  const packed = await packLargeComments(data);
  expect(JSON.stringify(packed).length).toBeLessThan(512 * 1024);
  expect(packed.notebook).toBe('user markdown');
  expect(packed.compressedComments).toMatch(/^H4s/u);
  expect(await unpackLargeComments(packed)).toEqual(data);
});

it('fits high-entropy CJK comments and notebook mirrors into a draft without truncation', async () => {
  const { packLargeComments, unpackLargeComments } =
    await import('@shared/sessionDrafts/largeComments');
  let seed = 7;
  const text = Array.from({ length: 185000 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String.fromCharCode(0x4e00 + (seed % 20000));
  }).join('');
  // Compressing the comment alone still exceeds the budget in either
  // format. The notebook by itself is smaller than the trigger.
  const mixed = { notebook: 'n'.repeat(500000), commentDrafts: { one: text.slice(0, 12000) } };
  const combined = await packLargeComments(mixed);
  expect(combined.notebook).toBeUndefined();
  expect(measureSessionDraftValueBytes(combined)).toBeLessThan(SESSION_DRAFT_MAX_ENVELOPE_BYTES);
  expect(await unpackLargeComments(combined)).toEqual(mixed);
  for (const mirror of [90000, 185000, 0]) {
    const comment = mirror ? text.slice(0, mirror) + '增补甲' : text;
    const data = {
      captures: [{ id: 'one', comment }],
      ...(mirror ? { notebook: 'note\n' + comment } : {})
    };
    const stored = await packLargeComments(data);
    expect(new TextEncoder().encode(JSON.stringify(stored)).length).toBeLessThan(512 * 1024 - 8192);
    expect(await unpackLargeComments(stored)).toEqual(data);
  }
});

it('restores confirmed and pending edits independently after a large notebook mirror diverges', async () => {
  const { packLargeComments, unpackLargeComments } =
    await import('@shared/sessionDrafts/largeComments');
  let seed = 507;
  const original = Array.from({ length: 185003 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String.fromCharCode(19968 + Math.floor((seed / 4294967296) * 20000));
  }).join('');
  const comment = '新开头' + original.slice(0, 95000) + '中间再改' + original.slice(95000) + '结束';
  const data = {
    notebook: 'Section\n' + original + '\n',
    highlights: [{ id: 'a', comment }],
    commentDrafts: { a: comment + '终' }
  };
  const packed = await packLargeComments(data);
  expect(new TextEncoder().encode(JSON.stringify(packed)).length).toBeLessThan(512 * 1024 - 8192);
  expect(await unpackLargeComments(packed)).toEqual(data);
});

// Only the platform transport and storage are local. Exercise the actual save,
// lease creation, byte validation and readback through a fresh client.
function draftStoreFor(draft: SessionDraftClientEnvelope) {
  const storage = createMemoryStorageArea();
  const storageKey = createSessionDraftStorageKey(draft);
  const area = {
    ...storage,
    getAll: () => storage.getMany([SESSION_DRAFT_INDEX_KEY, storageKey])
  };
  const created = createSessionDraftStore(area, {
    ownerLivenessProbe: () => Promise.resolve('inactive'),
    createLeaseId: () => 'l'.repeat(128)
  });
  if (!created.ok) throw new Error(created.code);
  const sender = asType<RuntimeMessageSender>((message: RuntimeMessage) =>
    handleSessionDraftMessage(created.store, normalizeSessionDraftStoredValue(message), {
      tabId: 9,
      frameId: 0,
      windowId: 11
    })
  );
  return {
    sender,
    store: created.store,
    repository: createSessionDraftRepository(sender),
    async read() {
      const result = await createSessionDraftRepository(sender).readExact({
        operation: 'readExact',
        key: storageKey
      });
      if (result.outcome !== 'found' || result.envelope.schemaVersion !== 2)
        throw new Error(result.outcome);
      expect(measureSessionDraftValueBytes(result.envelope)).toBeLessThanOrEqual(
        SESSION_DRAFT_MAX_ENVELOPE_BYTES
      );
      return result.envelope;
    }
  };
}

function mixedReaderDraft(notebook: string, notebookBase = 'initial', comment = '') {
  const selectedText = '摘'.repeat(3000);
  const draft = buildReaderSessionDraftEnvelope({
    draftId: 'mixed',
    pageTitle: 'Audit',
    pageUrl,
    createdAt: 1,
    now: 2,
    status: 'restorable',
    highlights: [
      {
        id: 'h',
        comment,
        createdAt: 1,
        selectedHtml: '<p>' + selectedText + '</p>',
        selectedText,
        fragmentUrl: pageUrl + '#:~:text=a',
        wrapper: asType<HTMLElement>({}),
        wrapperSegments: []
      }
    ],
    commentDrafts: {},
    notebook,
    notebookBase,
    notebookMeta: { reader: true },
    ...(comment ? { notebookFootnotes: ['h'] } : {})
  });
  if (!draft) throw new Error('Missing Reader draft');
  return draft;
}

it.each([164000, 168000, 169000, 170000, 171000, 172000, 173000, 174000, 175000, 176000])(
  'stores a short Reader replacement with a %i-character baseline and a pending annotation',
  async (length) => {
    const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
    const comment = '评'.repeat(length);
    const draft = mixedReaderDraft(
      'Keep just this line',
      '摘'.repeat(3000) + '\n[^1]: ' + comment,
      comment
    );
    draft.payload.commentDrafts = { h: comment + '改' };
    const store = draftStoreFor(draft);
    await store.repository.save(draft);
    const record = await store.read();
    expect(record.payload.notebook).toBe('Keep just this line');
    expect(record.payload.notebookMeta).toMatchObject({ reader: true });
    expect(measureSessionDraftValueBytes(record)).toBeLessThan(
      SESSION_DRAFT_MAX_ENVELOPE_BYTES - 8192
    );
    const expanded = await unpackLargeComments(record.payload);
    expect(expanded.highlights).toEqual(draft.payload.highlights);
    expect(expanded.commentDrafts).toEqual(draft.payload.commentDrafts);
  }
);

it.each(['', '![diagram](aiob-attachment:old-id)'])(
  'detaches an oversized generated baseline while preserving uncompressed body "%s"',
  async (notebook) => {
    const draft = mixedReaderDraft(notebook, '源'.repeat(170000));
    const store = draftStoreFor(draft);
    await store.repository.save(draft);
    expect((await store.read()).payload).toMatchObject({
      notebook,
      notebookBase: '',
      notebookMeta: { reader: true, detached: true }
    });
  }
);

it('removes only the rebuildable range baseline before compressing a large annotation once', async () => {
  const { packLargeComments, unpackLargeComments } =
    await import('@shared/sessionDrafts/largeComments');
  const text = '文'.repeat(168000);
  const draft = mixedReaderDraft(
    'Shared block'.repeat(200),
    'Shared block'.repeat(200) + text,
    text
  );
  expect(draft.payload.notebookBaseParts).toBeDefined();
  const streams = vi.spyOn(Blob.prototype, 'stream');
  try {
    const stored = await packLargeComments(SessionDraftPayloadSchema.parse(draft.payload), draft);
    expect(streams).toHaveBeenCalledTimes(1);
    expect(stored).not.toHaveProperty('notebookBaseParts');
    expect(stored).toMatchObject({ notebookBase: '', notebookMeta: { detached: true } });
    const expanded = await unpackLargeComments(stored);
    expect(expanded.highlights).toEqual(draft.payload.highlights);
    expect(expanded.notebook).toBe(draft.payload.notebook);
  } finally {
    streams.mockRestore();
  }
});

it.each(['aiob-attachment: ', 'aiob-attachment;', 'aiob-attachment:'])(
  'round-trips the protocol name as plain notebook text with marker "%s"',
  async (marker) => {
    const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
    const draft = mixedReaderDraft('文'.repeat(170000) + marker);
    const store = draftStoreFor(draft);
    await store.repository.save(draft);
    expect(await unpackLargeComments((await store.read()).payload)).toEqual(draft.payload);
  }
);

it.each([
  '![link](aiob-attachment:image-1)',
  'aiob-attachment:ai-image-' + 'f'.repeat(64),
  'aiob-attachment:unknown',
  '![legacy](aiob-attachment: old id)'
])(
  'keeps the prior version when an oversized note contains a visible reference %s',
  async (marker) => {
    const draft = mixedReaderDraft('last saved');
    draft.status = 'active';
    const store = draftStoreFor(draft);
    await store.repository.save(draft);
    const prior = await store.read();
    const latest = mixedReaderDraft('文'.repeat(170000) + marker);
    await expect(store.repository.save(latest)).rejects.toThrow('PAYLOAD_TOO_LARGE');
    expect(await store.read()).toEqual(prior);
  }
);

it.each([165000, 170000, 172100, 180000])(
  'round-trips a Reader notebook of %i CJK characters alongside a 3000-character excerpt and HTML',
  async (length) => {
    const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
    const draft = mixedReaderDraft('超'.repeat(length));
    const store = draftStoreFor(draft);
    await store.repository.save(draft);
    const record = await store.read();
    expect(record.status).toBe('restorable');
    expect(Boolean(record.payload.compressedComments)).toBe(length !== 165000);
    expect(await unpackLargeComments(record.payload)).toEqual(draft.payload);
  }
);

it('packs short Video comments and pending edits together while keeping attachment links visible', async () => {
  const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
  const captures = Array.from({ length: 20 }, (_, i) => ({
    kind: 'timestamp' as const,
    id: 'ts-' + i,
    timeSec: i,
    createdAt: 1,
    url: pageUrl,
    comment: '评'.repeat(3900) + i
  }));
  const payload = buildVideoSessionDraftPayload({
    platform: 'unknown',
    videoId: null,
    videoUrl: pageUrl,
    videoTitle: 'Video',
    canonicalUrl: pageUrl,
    captures,
    commentDrafts: Object.fromEntries(captures.map(({ id, comment }) => [id, comment + '改'])),
    notebook: '![image](aiob-attachment:image-1)' + 'n'.repeat(62000)
  });
  const draft = createVideoSessionDraftEnvelope({
    draftId: 'short',
    pageTitle: 'Video',
    pageUrl,
    updatedAt: 1,
    payload
  });
  expect(measureSessionDraftValueBytes(payload)).toBeGreaterThan(SESSION_DRAFT_MAX_ENVELOPE_BYTES);
  const store = draftStoreFor(draft);
  await store.repository.save(draft);
  const record = await store.read();
  expect(record.payload.notebook).toBe(payload.notebook);
  expect(await unpackLargeComments(record.payload)).toEqual(payload);
});

it('accounts for a long page title and the store-issued lease, preserving the last save on genuine overflow', async () => {
  const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
  const pageTitle = '标'.repeat(4096);
  const draft = buildReaderSessionDraftEnvelope({
    draftId: 'long-title',
    pageTitle,
    pageUrl,
    createdAt: 1,
    now: 2,
    status: 'active',
    highlights: [],
    commentDrafts: {},
    notebook: 'x'
  });
  if (!draft) throw new Error('Missing Reader draft');
  // Without the lease this fits, even though the title occurs twice.
  draft.payload.notebook += 'n'.repeat(
    SESSION_DRAFT_MAX_ENVELOPE_BYTES - 64 - measureSessionDraftValueBytes(draft)
  );
  expect(measureSessionDraftValueBytes(draft.payload)).toBeLessThan(
    SESSION_DRAFT_MAX_ENVELOPE_BYTES - 8192
  );
  const store = draftStoreFor(draft);
  await store.repository.save(draft);
  const record = await store.read();
  expect(record.lease?.leaseId).toHaveLength(128);
  expect(await unpackLargeComments(record.payload)).toEqual(draft.payload);
  await expect(
    store.repository.save({
      ...draft,
      payload: {
        ...draft.payload,
        notebook: '![image](aiob-attachment:image-1)' + draft.payload.notebook
      }
    })
  ).rejects.toThrow('PAYLOAD_TOO_LARGE');
  expect(await store.read()).toEqual(record);
});

it('budgets a Video release against the in-flight title retained by the store', async () => {
  const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
  const payload = buildVideoSessionDraftPayload({
    platform: 'unknown',
    videoId: null,
    videoUrl: pageUrl,
    videoTitle: 'Video',
    canonicalUrl: pageUrl,
    captures: [],
    commentDrafts: {},
    notebook: 'previous'
  });
  const draft = createVideoSessionDraftEnvelope({
    draftId: 'handoff',
    pageTitle: 'Video',
    pageUrl,
    updatedAt: 1,
    payload
  });
  const latest = { ...draft, payload: { ...payload, notebook: 'x'.repeat(513000) } };
  const store = draftStoreFor(draft);
  const repository = createSessionDraftRepository(
    asType<RuntimeMessageSender>(async (message: RuntimeMessage) => {
      const result = await store.sender(message);
      const { request } = SessionDraftRuntimeMessageSchema.parse(message);
      if (request.operation === 'save' && request.requestId === 'predecessor') {
        // Leave after the store has committed but before the editor sees its receipt.
        await repository.releaseAfterSave(request.requestId, latest);
      }
      return result;
    })
  );
  await repository.save(draft);
  const pageTitle = '标'.repeat(4096);
  await repository.save({ ...draft, pageTitle }, { requestId: 'predecessor' });
  const record = await store.read();
  expect(record.status).toBe('restorable');
  expect(record.pageTitle).toBe(pageTitle);
  expect(await unpackLargeComments(record.payload)).toEqual(latest.payload);
});

it('leaves legacy screenshot-only rows unchanged beside compressed comments', async () => {
  const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
  const { createVideoScreenshotCacheStorageKey } =
    await import('@shared/videoScreenshotCache/types');
  const pageKey = createSessionDraftPageKey('video', pageUrl);
  const screenshotRef = {
    schemaVersion: 1,
    pageKey,
    captureId: 'frame',
    id: 'shot',
    key: createVideoScreenshotCacheStorageKey({
      pageKey,
      captureId: 'frame',
      screenshotId: 'shot'
    }),
    fileName: 'shot.jpg',
    mimeType: 'image/jpeg',
    byteLength: 1,
    capturedAt: 1,
    expiresAt: 1001
  };
  const media = { id: 'frame', kind: 'timestamp', screenshotRef };
  const payload = {
    mode: 'video',
    captures: [media, { id: 'note', kind: 'timestamp', comment: '评'.repeat(180000) }]
  };
  const draft = createVideoSessionDraftEnvelope({
    draftId: 'legacy-frame',
    pageTitle: 'Video',
    pageUrl,
    updatedAt: 1,
    payload: buildVideoSessionDraftPayload({
      platform: 'unknown',
      videoId: null,
      videoUrl: pageUrl,
      videoTitle: 'Video',
      canonicalUrl: pageUrl,
      captures: [],
      commentDrafts: {}
    })
  });
  const store = draftStoreFor(draft);
  for (const row of [{ id: 'empty' }, { ...media, comment: 42 }, { ...media, id: 'foreign' }]) {
    await expect(store.repository.save({ ...draft, payload: { captures: [row] } })).rejects.toThrow(
      'PAYLOAD_INVALID'
    );
  }
  await store.repository.save({ ...draft, payload });
  const record = await store.read();
  expect(record.payload).toHaveProperty('compressedComments');
  expect(record.payload).toMatchObject({ captures: [media, { id: 'note' }] });
  expect(await unpackLargeComments(record.payload)).toEqual(payload);
});

it('rejects a missing Reader comment instead of creating an unreadable draft', async () => {
  const draft = mixedReaderDraft('Saved text');
  const store = draftStoreFor(draft);
  const row = draft.payload.highlights?.[0];
  if (!row) throw new Error('Missing highlight');
  // Remove only the required comment from the serialized input.
  const { comment, ...invalid } = row;
  expect(comment).toBe('');
  const { draftId, pageUrl, pageTitle, mode } = draft;
  await expect(
    store.repository.saveExact({
      operation: 'save',
      requestId: 'no-comment',
      expectedRevision: null,
      key: createSessionDraftStorageKey(draft),
      draft: { draftId, pageUrl, pageTitle, mode, payload: { highlights: [invalid] } }
    })
  ).resolves.toEqual({ outcome: 'conflict', code: 'PAYLOAD_INVALID' });
});

it('sends the normal compressed notebook in one small request before the store validates it', async () => {
  const { unpackLargeComments } = await import('@shared/sessionDrafts/largeComments');
  const comment = '评'.repeat(176000);
  const draft = mixedReaderDraft(
    'Keep just this line',
    '摘'.repeat(3000) + '\n[^1]: ' + comment,
    comment
  );
  draft.payload.commentDrafts = { h: comment + ' pending' };
  draft.status = 'active';
  const store = draftStoreFor(draft);
  const sizes: number[] = [];
  const repository = createSessionDraftRepository(
    asType<RuntimeMessageSender>((message: RuntimeMessage) => {
      sizes.push(measureSessionDraftValueBytes(SessionDraftRuntimeMessageSchema.parse(message)));
      return store.sender(message);
    })
  );
  await repository.save(draft);
  expect(sizes).toHaveLength(1);
  expect(sizes[0]).toBeLessThan(32 * 1024);
  const restored = await unpackLargeComments((await store.read()).payload);
  expect(restored).toEqual(draft.payload);
});

it('interrupts unfinished page compression and sends the current body before teardown', async () => {
  const compression = await import('@shared/sessionDrafts/largeComments');
  const { createSessionDraftPersister } =
    await import('@content/sessionDrafts/sessionDraftPersister');
  const initial = mixedReaderDraft('preparing');
  initial.status = 'active';
  const latest = mixedReaderDraft('last body before teardown');
  const store = draftStoreFor(initial);
  let release = () => {};
  let signal = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const spy = vi.spyOn(compression, 'packLargeComments').mockImplementationOnce(async (payload) => {
    signal();
    await blocked;
    return payload;
  });
  const active = store.repository.save(initial);
  try {
    await started;
    const persister = createSessionDraftPersister({
      repository: store.repository,
      buildEnvelope: () => latest
    });
    const pending = persister.scheduleSave();
    const transfer = store.repository.exit(
      persister,
      () => latest,
      () => undefined
    );
    expect(transfer).toBeUndefined();
    await expect(active).resolves.toMatchObject({ payload: { notebook: latest.payload.notebook } });
    await persister.dispose();
    await pending;
  } finally {
    release();
    spy.mockRestore();
  }
  expect(await store.read()).toMatchObject({
    revision: 1,
    payload: { notebook: latest.payload.notebook }
  });
});

describe('ambiguous write sequences with the real message store', () => {
  for (const stage of ['first', 'active', 'renew']) {
    for (const loss of ['offline', 'refused', 'committed', 'lost']) {
      it(stage + ' ' + loss + ' survives another failure, a reversal or an exit', async () => {
        const { createSessionDraftPersister } =
          await import('@content/sessionDrafts/sessionDraftPersister');
        for (const path of ['exit', 'retry-exit', 'stay', 'return']) {
          const draft = mixedReaderDraft('original');
          draft.status = 'active';
          const store = draftStoreFor(draft);
          const operation = stage === 'renew' ? 'renewLease' : 'save';
          const failures = path === 'retry-exit' ? 2 : 1;
          const attempts: RuntimeMessage[] = [];
          let armed = false;
          const repository = createSessionDraftRepository(
            asType<RuntimeMessageSender>(async (message: RuntimeMessage) => {
              const { request } = SessionDraftRuntimeMessageSchema.parse(message);
              if (!armed || request.operation !== operation || attempts.length >= failures)
                return store.sender(message);
              attempts.push(message);
              if (loss === 'offline') return;
              if (loss !== 'refused') await store.sender(message);
              return loss === 'lost' ? undefined : { outcome: 'conflict', code: 'STORAGE_FAILURE' };
            })
          );
          await repository.selectAndClaim({
            operation: 'selectAndClaim',
            requestId: 'before-edit',
            mode: 'reader',
            pageUrl
          });
          const existing = stage === 'first' ? undefined : await repository.save(draft);
          let value = 'A';
          const buildEnvelope = () => ({
            ...draft,
            payload: { ...draft.payload, notebook: value }
          });
          const persister = createSessionDraftPersister({ repository, buildEnvelope });
          const save = async () => Promise.all([persister.scheduleSave(), persister.flushNow()]);
          armed = true;
          if (stage === 'renew' && existing?.lease) {
            await repository
              .renewLease({
                operation: 'renewLease',
                key: createSessionDraftStorageKey(draft),
                requestId: 'held-renew',
                leaseId: existing.lease.leaseId,
                expectedRevision: existing.revision
              })
              .catch(() => undefined);
          } else await expect(save()).rejects.toThrow();
          if (failures === 2) {
            value = 'B';
            await expect(save()).rejects.toThrow();
          }
          expect(attempts).toHaveLength(failures);
          value = path === 'return' ? 'original' : failures === 2 ? 'C' : 'B';
          if (path === 'stay') {
            await save();
            expect((await store.read()).payload.notebook).toBe('B');
            value = 'C';
            await save();
            expect((await store.read()).payload.notebook).toBe('C');
            value = 'A';
            await save();
            expect((await store.read()).payload.notebook).toBe('A');
          } else {
            const waiting = persister.scheduleSave();
            const transfer = repository.exit(persister, buildEnvelope, () => {});
            expect(transfer).toBeDefined();
            await transfer;
            await waiting;
            expect(await store.read()).toMatchObject({
              status: 'restorable',
              payload: { notebook: value }
            });
          }
          // Deliver the older operation after the successor, including a request
          // the writer had never seen. No late reply may change the new revision.
          const before = await store.read();
          await store.sender(attempts[0]);
          expect(await store.read()).toEqual(before);
          await persister.dispose().catch(() => undefined);
        }
      });
    }
  }
});

describe('saving and renewing the same lease', () => {
  function barrier() {
    let resolve = () => {};
    const promise = new Promise<void>((release) => {
      resolve = release;
    });
    return { promise, resolve };
  }
  for (const fault of ['offline', 'storage', 'held-error', 'committed', 'held-success']) {
    for (const count of [0, 1, 2, 3]) {
      it(fault + ' followed by ' + count + ' lease ticks', async () => {
        const { createSessionDraftPersister } =
          await import('@content/sessionDrafts/sessionDraftPersister');
        const draft = mixedReaderDraft('original');
        draft.status = 'active';
        const key = createSessionDraftStorageKey(draft);
        for (const step of [
          'only',
          'exit',
          'stay',
          'return',
          'renew-failure',
          'renew-offline',
          'renew-missing-reply',
          'renew-live',
          'renew-again',
          'fail-again'
        ]) {
          const store = draftStoreFor(draft);
          let fail = false;
          const renewals: string[] = [];
          const signal = barrier();
          const gate = barrier();
          const saves: RuntimeMessage[] = [];
          const repository = createSessionDraftRepository(
            asType<RuntimeMessageSender>(async (message: RuntimeMessage) => {
              const { request } = SessionDraftRuntimeMessageSchema.parse(message);
              if (request.operation === 'renewLease' && request.requestId === 'last-renew') {
                renewals.push(request.requestId);
                if (step === 'renew-live' && renewals.length === 2) return store.sender(message);
                if (step === 'renew-failure')
                  return { outcome: 'conflict', code: 'STORAGE_FAILURE' };
                if (step !== 'renew-offline') await store.sender(message);
                return;
              }
              if (request.operation !== 'save' || !fail) return store.sender(message);
              saves.push(message);
              if (step === 'fail-again' && request.draft.payload.notebook === 'B') return;
              if (saves.length > 1) return store.sender(message);
              const result =
                fault === 'committed' || fault === 'held-success'
                  ? await store.sender(message)
                  : { outcome: 'conflict', code: 'STORAGE_FAILURE' };
              signal.resolve();
              if (fault.startsWith('held')) await gate.promise;
              return fault === 'offline' || fault === 'committed' ? undefined : result;
            })
          );
          const baseline = await repository.save(draft);
          const leaseId = baseline.lease?.leaseId;
          if (!leaseId) throw Error('missing lease');
          let version = baseline.revision;
          let text = 'A';
          const buildEnvelope = () => ({ ...draft, payload: { ...draft.payload, notebook: text } });
          const persister = createSessionDraftPersister({
            repository,
            buildEnvelope,
            delayMs: 60000
          });
          const save = () => Promise.all([persister.scheduleSave(), persister.flushNow()]);
          fail = true;
          const first = save().catch(() => undefined);
          await signal.promise;
          if (!fault.startsWith('held')) await first;
          try {
            for (let tick = 0; tick < count; tick++) {
              const result = await repository.renewLease({
                operation: 'renewLease',
                requestId: 'renew-' + tick,
                leaseId,
                key,
                expectedRevision: version
              });
              if (result.outcome === 'renewed') {
                expect(result.envelope?.lease?.leaseId).toBe(leaseId);
                expect(result.revision).toBe(version + 1);
                version = result.revision;
              } else {
                expect(['committed', 'held-success']).toContain(fault);
                expect(result).toMatchObject({ outcome: 'conflict', code: 'REVISION_CONFLICT' });
              }
            }
            if (step.startsWith('renew-')) {
              const renewal = await repository
                .renewLease({
                  operation: 'renewLease',
                  requestId: 'last-renew',
                  key,
                  leaseId,
                  expectedRevision: version
                })
                .catch(() => undefined);
              expect(renewal?.outcome).not.toBe('renewed');
              if (step === 'renew-again') {
                for (let i = 0; i < 3; i++)
                  await repository
                    .renewLease({
                      operation: 'renewLease',
                      requestId: 'other-' + i,
                      key,
                      leaseId,
                      expectedRevision: version
                    })
                    .catch(() => undefined);
                expect(renewals).toEqual(Array(4).fill('last-renew'));
              }
            }
            if (step === 'stay' || step === 'renew-live') {
              if (count === 0 && step === 'stay') gate.resolve();
              await first;
              for (const next of ['B', 'C', 'A']) {
                text = next;
                await save();
                const current = await store.read();
                expect(current.payload.notebook).toBe(next);
                if (
                  step === 'stay' &&
                  count > 0 &&
                  next === 'B' &&
                  !['committed', 'held-success'].includes(fault)
                ) {
                  const writes = saves.map(
                    (m) => SessionDraftRuntimeMessageSchema.parse(m).request
                  );
                  expect(writes).toHaveLength(2);
                  if (writes[0].operation !== 'save' || writes[1].operation !== 'save')
                    throw Error('Expected two saves');
                  expect(writes[0].requestId).not.toBe(writes[1].requestId);
                  expect(writes[1]).toMatchObject({
                    expectedRevision: version,
                    draft: { payload: { notebook: 'B' } }
                  });
                }
                expect(current.lease?.leaseId).toBe(leaseId);
              }
              if (step === 'renew-live') expect(renewals).toEqual(['last-renew', 'last-renew']);
            } else {
              if (step === 'fail-again') {
                gate.resolve();
                await first;
                text = 'B';
                await expect(save()).rejects.toThrow();
                expect(
                  SessionDraftRuntimeMessageSchema.parse(saves[saves.length - 1]).request
                ).toMatchObject({ draft: { payload: { notebook: 'B' } } });
              }
              if (step !== 'only') {
                text = step === 'return' ? 'original' : step === 'fail-again' ? 'C' : 'B';
                void persister.scheduleSave();
              }
              const transfer = repository.exit(persister, buildEnvelope, () => {});
              expect(transfer).toBeDefined();
              await transfer;
              expect(await store.read()).toMatchObject({
                status: 'restorable',
                payload: { notebook: text }
              });
            }
            const latest = await store.read();
            gate.resolve();
            await first;
            await store.sender(saves[0]);
            expect(await store.read()).toEqual(latest);
          } finally {
            gate.resolve();
            await first;
            await persister.dispose().catch(() => undefined);
          }
        }
      });
    }
  }
});

it.each(['claimed', 'deleted'])(
  'never revives a failed edit after the renewed key is %s',
  async (operation) => {
    const { createSessionDraftPersister } =
      await import('@content/sessionDrafts/sessionDraftPersister');
    const draft = mixedReaderDraft('before');
    draft.status = 'active';
    const key = createSessionDraftStorageKey(draft);
    const { store, sender } = draftStoreFor(draft);
    let block = false;
    const repo = createSessionDraftRepository(
      asType<RuntimeMessageSender>((message: RuntimeMessage) => {
        if (block && SessionDraftRuntimeMessageSchema.parse(message).request.operation === 'save') {
          block = false;
          return Promise.resolve(undefined);
        }
        return sender(message);
      })
    );
    const original = await repo.save(draft);
    if (!original.lease) throw Error('missing active lease');
    let text = 'A';
    const buildEnvelope = () => ({ ...draft, payload: { ...draft.payload, notebook: text } });
    const persister = createSessionDraftPersister({ repository: repo, buildEnvelope });
    const save = () => Promise.all([persister.scheduleSave(), persister.flushNow()]);
    block = true;
    await expect(save()).rejects.toThrow();
    for (const expectedRevision of [1, 2]) {
      expect(
        (
          await repo.renewLease({
            key,
            operation: 'renewLease',
            leaseId: original.lease.leaseId,
            requestId: 'renew' + expectedRevision,
            expectedRevision
          })
        ).outcome
      ).toBe('renewed');
    }
    const released = await store.releaseLease(
      {
        operation: 'releaseLease',
        requestId: 'other-exit',
        leaseId: original.lease.leaseId,
        expectedRevision: 3,
        key
      },
      { tabId: 9, frameId: 0, windowId: 11 }
    );
    expect(released.outcome).toBe('released');
    const other = { tabId: 11, frameId: 0 };
    const claimed = await store.selectAndClaim(
      { operation: 'selectAndClaim', requestId: 'new-owner', mode: 'reader', pageUrl },
      other
    );
    if (claimed.outcome !== 'claimed' || !claimed.envelope?.lease) throw Error('not claimed');
    if (operation === 'deleted') {
      const exact = { key, leaseId: claimed.envelope.lease.leaseId };
      const end = await store.finalizeExact(
        {
          ...exact,
          operation: 'finalizeExact',
          status: 'discarded',
          requestId: 'cancel',
          expectedRevision: claimed.revision
        },
        other
      );
      if (end.outcome !== 'finalized') throw Error('not finalized');
      expect(
        (
          await store.removeExact(
            {
              ...exact,
              operation: 'removeExact',
              requestId: 'remove',
              expectedRevision: end.revision
            },
            other
          )
        ).outcome
      ).toBe('removed');
    }
    const before = await store.readExact({ operation: 'readExact', key });
    text = 'B';
    await expect(repo.exit(persister, buildEnvelope, () => {}, true)).rejects.toThrow();
    await expect(save()).rejects.toThrow();
    expect(await store.readExact({ operation: 'readExact', key })).toEqual(before);
    // A clean old client must not confuse the other owner's cancellation with retention either.
    const old = createSessionDraftRepository(sender);
    old.adoptClaimed(original);
    await expect(old.save(buildEnvelope())).rejects.toThrow();
    expect(await store.readExact({ operation: 'readExact', key })).toEqual(before);
    await persister.dispose().catch(() => undefined);
  }
);
