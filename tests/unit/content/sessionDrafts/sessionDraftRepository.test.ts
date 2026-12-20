import { describe, expect, it, vi } from 'vitest';

import { createSessionDraftRepository } from '../../../../src/content/sessionDrafts/sessionDraftRepository';
import {
  createSessionDraftPageKey,
  createSessionDraftStorageKey,
  SESSION_DRAFT_LEASE_DURATION_MS,
  SESSION_DRAFT_MAX_ENVELOPE_BYTES,
  measureSessionDraftValueBytes,
  SESSION_DRAFT_RUNTIME_MESSAGE_TYPE,
  SessionDraftRuntimeMessageSchema,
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
      await import('@content/sessionDrafts/largeComments');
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
    await import('@content/sessionDrafts/largeComments');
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
    await import('@content/sessionDrafts/largeComments');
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
    await import('@content/sessionDrafts/largeComments');
  let seed = 7;
  const text = Array.from({ length: 185000 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String.fromCharCode(0x4e00 + (seed % 20000));
  }).join('');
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
    await import('@content/sessionDrafts/largeComments');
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
