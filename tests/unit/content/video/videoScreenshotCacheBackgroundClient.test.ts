import {
  createSessionExportAttempt,
  readSessionExportAttempt,
  sessionExportSnapshotId
} from '@shared/sessionDrafts/exportAttempt';
/* @vitest-environment node */

import { describe, expect, it } from 'vitest';
import { serializeBlobAttachmentContent } from '@shared/attachments/clipAttachmentBinary';
import { createSessionDraftStoragePolicy } from '@shared/sessionDrafts';
import { createVideoScreenshotCacheClientRepository } from '@content/video/videoScreenshotCacheClientRepository';
import { createVideoScreenshotCacheRepository } from '../../../../src/infrastructure/videoScreenshotCache/repository';
import type {
  VideoScreenshotCacheBlobEntry,
  VideoScreenshotCacheBlobStore
} from '@shared/videoScreenshotCache/store';
import type { VideoCaptureScreenshot } from '@content/video/types';
import type { MessagingService } from '@platform/interfaces/messaging';
import {
  VIDEO_SCREENSHOT_CACHE_INDEX_KEY,
  createVideoScreenshotCacheStorageKey,
  type VideoScreenshotCacheRef
} from '../../../../src/shared/videoScreenshotCache/types';
import {
  VIDEO_SCREENSHOT_CACHE_MESSAGE,
  type SerializedVideoScreenshotCacheScreenshot,
  type VideoScreenshotCacheMessage,
  type VideoScreenshotCacheResponse
} from '../../../../src/shared/videoScreenshotCache/messages';
import {
  createBackgroundVideoScreenshotCacheHandler,
  type BackgroundVideoScreenshotCacheHandler
} from '../../../../src/background/services/videoScreenshotCacheService';
import {
  BASE_TIME,
  createScreenshot,
  MemoryBlobStore,
  MemoryStorageArea
} from './videoScreenshotCacheMemory';

function castMessageResult<TResult>(value: VideoScreenshotCacheResponse | undefined): TResult {
  return value as TResult;
}

class RejectingBlobStore extends MemoryBlobStore {
  constructor(
    private readonly failures: {
      put?: string;
      get?: string;
      deleteMany?: string;
      prune?: string;
    } = {}
  ) {
    super();
  }

  override put(entry: VideoScreenshotCacheBlobEntry): Promise<void> {
    if (this.failures.put) {
      return Promise.reject(new Error(this.failures.put));
    }
    return super.put(entry);
  }

  override get(key: string): Promise<VideoScreenshotCacheBlobEntry | null> {
    if (this.failures.get) {
      return Promise.reject(new Error(this.failures.get));
    }
    return super.get(key);
  }

  override deleteMany(keys: readonly string[]): Promise<void> {
    if (this.failures.deleteMany) {
      return Promise.reject(new Error(this.failures.deleteMany));
    }
    return super.deleteMany(keys);
  }

  override prune(options: Parameters<VideoScreenshotCacheBlobStore['prune']>[0]) {
    if (this.failures.prune) {
      return Promise.reject(new Error(this.failures.prune));
    }
    return super.prune(options);
  }
}

function createThrowingBlob(): Blob {
  const blob = new Blob(['firefox'], { type: 'image/jpeg' });
  Object.defineProperty(blob, 'arrayBuffer', {
    configurable: true,
    value: () => Promise.reject(new Error('Permission denied to access property "constructor"'))
  });
  return blob;
}

function requireSavedRef(
  result: Awaited<ReturnType<ReturnType<typeof createVideoScreenshotCacheRepository>['save']>>,
  label = 'expected screenshot cache save to succeed'
): VideoScreenshotCacheRef {
  expect(result.status).toBe('saved');
  if (result.status !== 'saved') {
    throw new Error(label);
  }
  return result.ref;
}

function createClientMessaging(
  handleMessage: BackgroundVideoScreenshotCacheHandler
): Pick<MessagingService, 'send'> {
  return {
    async send<TResult>(message: Parameters<MessagingService['send']>[0]): Promise<TResult> {
      return castMessageResult<TResult>(await handleMessage(message));
    }
  };
}

function createStaticMessaging(
  response: VideoScreenshotCacheResponse
): Pick<MessagingService, 'send'> {
  return {
    send<TResult>(): Promise<TResult> {
      return Promise.resolve(castMessageResult<TResult>(response));
    }
  };
}

function createRef(): VideoScreenshotCacheRef {
  return {
    schemaVersion: 1,
    pageKey: 'page-a',
    captureId: 'capture-a',
    id: 'shot-a',
    key: createVideoScreenshotCacheStorageKey({
      pageKey: 'page-a',
      captureId: 'capture-a',
      screenshotId: 'shot-a'
    }),
    fileName: 'shot-a.jpg',
    mimeType: 'image/jpeg',
    byteLength: 1,
    capturedAt: BASE_TIME,
    expiresAt: BASE_TIME + 1_000
  };
}

function expectNoLegacyScreenshotCacheWrites(area: MemoryStorageArea): void {
  expect(area.snapshotKeys()).toEqual([]);
}

function expectNoLegacyPayloadRows(area: MemoryStorageArea): void {
  expect(
    area
      .snapshotKeys()
      .filter(
        (key) =>
          key !== VIDEO_SCREENSHOT_CACHE_INDEX_KEY && key.startsWith('aiob.videoScreenshotCache.')
      )
  ).toEqual([]);
}

async function createSaveMessage(
  screenshot: VideoCaptureScreenshot,
  pageKey = 'page-a',
  captureId = 'capture-a'
): Promise<Extract<VideoScreenshotCacheMessage, { operation: 'save' }>> {
  if (screenshot.content?.kind !== 'blob') {
    throw new Error('createSaveMessage requires blob-backed screenshot content.');
  }

  return {
    type: VIDEO_SCREENSHOT_CACHE_MESSAGE,
    operation: 'save',
    input: {
      pageKey,
      captureId,
      screenshot: await serializeMessageScreenshot(screenshot)
    }
  };
}

async function serializeMessageScreenshot(
  screenshot: VideoCaptureScreenshot
): Promise<SerializedVideoScreenshotCacheScreenshot> {
  if (screenshot.content?.kind !== 'blob') {
    throw new Error('serializeMessageScreenshot requires blob-backed screenshot content.');
  }

  return {
    id: screenshot.id,
    fileName: screenshot.fileName,
    mimeType: screenshot.mimeType,
    capturedAt: screenshot.capturedAt,
    content: await serializeBlobAttachmentContent(screenshot.content.blob)
  };
}

it('never dispatches a cache operation that an unguarded older worker can execute', async () => {
  const messages: unknown[] = [];
  const client = createVideoScreenshotCacheClientRepository({
    messaging: createClientMessaging((m) => {
      messages.push(m);
      if (typeof m === 'object' && m && 'type' in m && m.type === 'AIIOB_VIDEO_SCREENSHOT_CACHE')
        throw Error('legacy handler executed');
      return Promise.resolve(undefined);
    })
  });
  const ref = createRef();
  const actions = [
    client.load(ref),
    client.remove(ref),
    client.removeMany([ref]),
    client.pruneExpired(),
    client.pruneToLimits()
  ];
  const results = await Promise.allSettled(actions);
  expect(results.map((x) => x.status)).toEqual(Array(5).fill('rejected'));
  expect(
    await client.save({
      pageKey: ref.pageKey,
      captureId: ref.captureId,
      screenshot: createScreenshot('next', 'frame')
    })
  ).toMatchObject({ status: 'skipped' });
  expect(messages).toHaveLength(6);
  for (const msg of messages)
    expect.soft(msg).toMatchObject({ type: 'AIIOB_VIDEO_SCREENSHOT_CACHE_GUARDED' });
});
it('refuses cleanup from either generation when live references cannot be checked', async () => {
  const blobStore = new MemoryBlobStore();
  const area = { local: new MemoryStorageArea() };
  const seed = createBackgroundVideoScreenshotCacheHandler(
    area,
    { now: () => BASE_TIME, withScreenshotReferences: (run) => run(new Set()) },
    { blobStore }
  );
  const original = await seed(await createSaveMessage(createScreenshot('shared', 'bytes')));
  if (!original?.success || original.operation !== 'save') throw Error('failed seed');
  const ref = requireSavedRef(original.result);
  const unavailable = createBackgroundVideoScreenshotCacheHandler(
    area,
    { now: () => BASE_TIME },
    { blobStore }
  );
  for (const type of ['AIIOB_VIDEO_SCREENSHOT_CACHE', 'AIIOB_VIDEO_SCREENSHOT_CACHE_GUARDED']) {
    expect
      .soft(await unavailable({ type, operation: 'removeMany', refs: [ref] }))
      .toMatchObject({ success: false });
    expect.soft(blobStore.peek(ref.key)?.id).toBe(ref.id);
  }
});

// These repository-only fixtures have no drafts. Production obtains the
// protected set from the live draft queue, exercised separately below.
function withEmptyDraftStore(
  ...args: Parameters<typeof createBackgroundVideoScreenshotCacheHandler>
) {
  const [storage, options, deps] = args;
  return createBackgroundVideoScreenshotCacheHandler(
    storage,
    { ...options, withScreenshotReferences: (run) => run(new Set()) },
    deps
  );
}
describe('background-owned video screenshot cache client', () => {
  it('serializes concurrent saves from separate content clients through one background owner and keeps storage.local empty', async () => {
    const blobStore = new MemoryBlobStore({ delayPageReads: true });
    const legacyArea = new MemoryStorageArea();
    const handleMessage = withEmptyDraftStore(
      { local: legacyArea },
      {
        now: () => BASE_TIME,
        ttlMs: 20
      },
      { blobStore }
    );
    const firstClient = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });
    const secondClient = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });

    const [first, second] = await Promise.all([
      firstClient.save({
        pageKey: 'page-a',
        captureId: 'capture-a',
        screenshot: createScreenshot('shot-a', 'frame-a')
      }),
      secondClient.save({
        pageKey: 'page-a',
        captureId: 'capture-b',
        screenshot: createScreenshot('shot-b', 'frame-b')
      })
    ]);

    const firstRef = requireSavedRef(first);
    const secondRef = requireSavedRef(second);
    expect(firstRef.expiresAt).toBe(BASE_TIME + 20);
    expect(secondRef.expiresAt).toBe(BASE_TIME + 20);
    expect(blobStore.snapshotMetadataIds().sort()).toEqual(['shot-a', 'shot-b']);
    expect(blobStore.peek(firstRef.key)).toMatchObject({ expiresAt: BASE_TIME + 20 });
    expect(blobStore.peek(secondRef.key)).toMatchObject({ expiresAt: BASE_TIME + 20 });
    expect(await legacyArea.get(firstRef.key)).toBeUndefined();
    expect(await legacyArea.get(secondRef.key)).toBeUndefined();
    expect(await legacyArea.get(VIDEO_SCREENSHOT_CACHE_INDEX_KEY)).toBeUndefined();
    expectNoLegacyScreenshotCacheWrites(legacyArea);
  });

  it('uses the injected generic storage policy ttl for background-owned cache refs', async () => {
    const blobStore = new MemoryBlobStore();
    const legacyArea = new MemoryStorageArea();
    const storagePolicy = createSessionDraftStoragePolicy({
      retentionPolicy: {
        retentionMs: 123_456,
        maxRestorablePages: null,
        maxItemsPerPage: null
      }
    });
    const handleMessage = withEmptyDraftStore(
      { local: legacyArea },
      {
        now: () => BASE_TIME,
        ttlMs: storagePolicy.videoScreenshotCacheTtlMs
      },
      { blobStore }
    );
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });

    const saved = await client.save({
      pageKey: 'page-a',
      captureId: 'capture-a',
      screenshot: createScreenshot('policy-shot', 'policy-frame')
    });

    const ref = requireSavedRef(saved);
    expect(ref.expiresAt).toBe(BASE_TIME + 123_456);
    expect(blobStore.peek(ref.key)).toMatchObject({ expiresAt: BASE_TIME + 123_456 });
    expect(await legacyArea.get(ref.key)).toBeUndefined();
    expect(await legacyArea.get(VIDEO_SCREENSHOT_CACHE_INDEX_KEY)).toBeUndefined();
    expectNoLegacyScreenshotCacheWrites(legacyArea);
  });

  it('loads screenshots through JSON-safe runtime messages while the durable bytes stay in the blob store', async () => {
    const blobStore = new MemoryBlobStore();
    const legacyArea = new MemoryStorageArea();
    const handleMessage = withEmptyDraftStore(
      { local: legacyArea },
      { now: () => BASE_TIME },
      { blobStore }
    );
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });

    const saved = await client.save({
      pageKey: 'page-a',
      captureId: 'capture-a',
      screenshot: createScreenshot('shot-a', 'frame-a')
    });
    const ref = requireSavedRef(saved);

    expect(blobStore.peek(ref.key)).not.toBeNull();
    expect(await legacyArea.get(ref.key)).toBeUndefined();
    expect(await legacyArea.get(VIDEO_SCREENSHOT_CACHE_INDEX_KEY)).toBeUndefined();
    expectNoLegacyScreenshotCacheWrites(legacyArea);

    const response = await handleMessage({
      type: VIDEO_SCREENSHOT_CACHE_MESSAGE,
      operation: 'load',
      ref
    });

    expect(response).toMatchObject({
      success: true,
      operation: 'load',
      status: 'loaded'
    });
    if (
      !response ||
      response.success !== true ||
      response.operation !== 'load' ||
      response.status !== 'loaded'
    ) {
      throw new Error('expected load response to include serialized screenshot content');
    }
    expect(response.screenshot.content).toEqual({
      encoding: 'base64',
      data: 'ZnJhbWUtYQ==',
      byteLength: 7
    });
    const responseValues = Object.values(response.screenshot);
    expect(responseValues.some((value) => value instanceof Blob)).toBe(false);
    expect(
      responseValues.some((value) => value instanceof ArrayBuffer || ArrayBuffer.isView(value))
    ).toBe(false);

    const loaded = await client.load(ref);
    expect(loaded).toMatchObject({
      id: 'shot-a',
      fileName: 'shot-a.jpg',
      mimeType: 'image/jpeg',
      capturedAt: BASE_TIME
    });
    await expect(loaded?.content?.blob.text()).resolves.toBe('frame-a');
  });

  it('migrates a valid legacy storage.local cache entry into the blob store on background load', async () => {
    const legacyArea = new MemoryStorageArea();
    const legacyRepository = createVideoScreenshotCacheRepository(legacyArea, {
      now: () => BASE_TIME
    });
    const legacyRef = requireSavedRef(
      await legacyRepository.save({
        pageKey: 'page-a',
        captureId: 'capture-a',
        screenshot: createScreenshot('legacy-shot', 'legacy-frame')
      })
    );

    const blobStore = new MemoryBlobStore();
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(
        withEmptyDraftStore({ local: legacyArea }, { now: () => BASE_TIME }, { blobStore })
      )
    });

    const loaded = await client.load(legacyRef);

    expect(loaded).toMatchObject({
      id: 'legacy-shot',
      fileName: 'legacy-shot.jpg',
      mimeType: 'image/jpeg',
      capturedAt: BASE_TIME
    });
    await expect(loaded?.content?.blob.text()).resolves.toBe('legacy-frame');
    expect(blobStore.peek(legacyRef.key)).not.toBeNull();
    expect(await legacyArea.get(legacyRef.key)).toBeUndefined();
    expectNoLegacyPayloadRows(legacyArea);
  });

  it('saves dataUrl-only screenshots through the background cache owner', async () => {
    const legacyArea = new MemoryStorageArea();
    const blobStore = new MemoryBlobStore();
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(
        withEmptyDraftStore({ local: legacyArea }, { now: () => BASE_TIME }, { blobStore })
      )
    });

    const saved = await client.save({
      pageKey: 'page-firefox',
      captureId: 'capture-firefox',
      screenshot: {
        id: 'shot-firefox',
        fileName: 'shot-firefox.jpg',
        mimeType: 'image/jpeg',
        capturedAt: BASE_TIME,
        dataUrl: 'data:image/jpeg;base64,ZmlyZWZveA=='
      }
    });
    const ref = requireSavedRef(saved);

    expect(blobStore.peek(ref.key)).not.toBeNull();
    const loaded = await client.load(ref);
    expect(loaded).toMatchObject({
      id: 'shot-firefox',
      fileName: 'shot-firefox.jpg',
      mimeType: 'image/jpeg',
      capturedAt: BASE_TIME
    });
    await expect(loaded?.content?.blob.text()).resolves.toBe('firefox');
  });

  it('saves the dataUrl fallback when Firefox blocks blob serialization in the content client', async () => {
    const legacyArea = new MemoryStorageArea();
    const blobStore = new MemoryBlobStore();
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(
        withEmptyDraftStore({ local: legacyArea }, { now: () => BASE_TIME }, { blobStore })
      )
    });

    const saved = await client.save({
      pageKey: 'page-firefox',
      captureId: 'capture-firefox',
      screenshot: {
        id: 'shot-firefox-fallback',
        fileName: 'shot-firefox-fallback.jpg',
        mimeType: 'image/jpeg',
        capturedAt: BASE_TIME,
        dataUrl: 'data:image/jpeg;base64,ZmlyZWZveA==',
        content: {
          kind: 'blob',
          blob: createThrowingBlob(),
          byteLength: 7
        }
      }
    });
    const ref = requireSavedRef(saved);

    expect(blobStore.peek(ref.key)).not.toBeNull();
    const loaded = await client.load(ref);
    await expect(loaded?.content?.blob.text()).resolves.toBe('firefox');
    expectNoLegacyScreenshotCacheWrites(legacyArea);
  });

  it('serializes removeMany and prune operations through the background owner and deletes blob entries', async () => {
    let nowMs = BASE_TIME;
    const blobStore = new MemoryBlobStore({ delayPageReads: true });
    const legacyArea = new MemoryStorageArea();
    const handleMessage = withEmptyDraftStore(
      { local: legacyArea },
      {
        now: () => nowMs,
        ttlMs: 20
      },
      { blobStore }
    );
    const firstClient = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });
    const secondClient = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });

    const firstRef = requireSavedRef(
      await firstClient.save({
        pageKey: 'page-a',
        captureId: 'capture-a',
        screenshot: createScreenshot('shot-a', 'frame-a')
      })
    );
    const secondRef = requireSavedRef(
      await secondClient.save({
        pageKey: 'page-a',
        captureId: 'capture-b',
        screenshot: createScreenshot('shot-b', 'frame-b')
      })
    );

    nowMs += 25;

    await Promise.all([firstClient.removeMany([firstRef]), secondClient.pruneExpired()]);

    expect(blobStore.peek(firstRef.key)).toBeNull();
    expect(blobStore.peek(secondRef.key)).toBeNull();
    expect(blobStore.snapshotKeys()).toEqual([]);
    expect(await legacyArea.get(firstRef.key)).toBeUndefined();
    expect(await legacyArea.get(secondRef.key)).toBeUndefined();
    expectNoLegacyPayloadRows(legacyArea);
  });

  it('returns a typed save skip when blob-store writes fail instead of rejecting the runtime message', async () => {
    const screenshot = createScreenshot('shot-a', 'frame-a');
    const handleMessage = withEmptyDraftStore(
      { local: new MemoryStorageArea() },
      { now: () => BASE_TIME },
      {
        blobStore: new RejectingBlobStore({
          put: 'Failed to write video screenshot cache blob entry.'
        })
      }
    );
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });

    await expect(
      client.save({
        pageKey: 'page-a',
        captureId: 'capture-a',
        screenshot
      })
    ).resolves.toEqual({
      status: 'skipped',
      reason: 'serialize-failed',
      error: 'Failed to write video screenshot cache blob entry.'
    });

    await expect(handleMessage(await createSaveMessage(screenshot))).resolves.toEqual({
      success: true,
      operation: 'save',
      result: {
        status: 'skipped',
        reason: 'serialize-failed',
        error: 'Failed to write video screenshot cache blob entry.'
      }
    });
  });

  it('distinguishes a read failure from a confirmed miss', async () => {
    const ref = createRef();
    const handleMessage = withEmptyDraftStore(
      { local: new MemoryStorageArea() },
      { now: () => BASE_TIME },
      {
        blobStore: new RejectingBlobStore({
          get: 'Failed to read video screenshot cache blob entry.'
        })
      }
    );
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createClientMessaging(handleMessage)
    });

    await expect(
      handleMessage({
        type: VIDEO_SCREENSHOT_CACHE_MESSAGE,
        operation: 'load',
        ref
      })
    ).resolves.toMatchObject({ success: false });
    await expect(client.load(ref)).rejects.toThrow();
  });

  it('rejects removeMany when the background mutation response fails', async () => {
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createStaticMessaging({
        success: false,
        error: 'background cleanup failed'
      })
    });

    await expect(client.removeMany([createRef()])).rejects.toThrow('background cleanup failed');
  });

  it('returns a technical save error code when the background response shape is invalid', async () => {
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createStaticMessaging({} as VideoScreenshotCacheResponse)
    });

    await expect(
      client.save({
        pageKey: 'page-a',
        captureId: 'capture-a',
        screenshot: createScreenshot('shot-invalid', 'frame-invalid')
      })
    ).resolves.toEqual({
      status: 'skipped',
      reason: 'serialize-failed',
      error: 'VIDEO_SCREENSHOT_CACHE_INVALID_RESPONSE'
    });
  });

  it('rejects pruneExpired when the background mutation operation mismatches', async () => {
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createStaticMessaging({
        success: true,
        operation: 'pruneToLimits'
      })
    });

    await expect(client.pruneExpired()).rejects.toThrow('Unexpected pruneExpired response.');
  });

  it('resolves mutation requests only after a matching background response', async () => {
    const client = createVideoScreenshotCacheClientRepository({
      messaging: createStaticMessaging({
        success: true,
        operation: 'removeMany'
      })
    });

    await expect(client.removeMany([createRef()])).resolves.toBeUndefined();
  });
});

it('serializes last-reference cleanup with active, released and unconfirmed video drafts', async () => {
  const { createSessionDraftStore } =
    await import('../../../../src/background/services/sessionDraftStore');
  const { createSessionDraftPageKey, createSessionDraftStorageKey } =
    await import('@shared/sessionDrafts');
  const local = new MemoryStorageArea();
  const blobStore = new MemoryBlobStore();
  const created = createSessionDraftStore(
    Object.assign(local, { getAll: () => local.getMany(local.snapshotKeys()) }),
    {
      ownerLivenessProbe: () => Promise.resolve<'inactive'>('inactive'),
      now: () => BASE_TIME,
      createLeaseId: () => 'lease'
    }
  );
  if (!created.ok) throw Error(created.code);
  const store = created.store;
  const client = createVideoScreenshotCacheClientRepository({
    messaging: createClientMessaging(
      createBackgroundVideoScreenshotCacheHandler(
        { local },
        { now: () => BASE_TIME, withScreenshotReferences: store.withScreenshotReferences },
        { blobStore }
      )
    )
  });
  const pageUrl = 'https://example.org/watch?v=one';
  const pageKey = createSessionDraftPageKey('video', pageUrl);
  const captureId = 'timestamp';
  const ref = requireSavedRef(
    await client.save({
      pageKey,
      captureId,
      screenshot: createScreenshot('shot-shared', 'original')
    })
  );
  const owner = { tabId: 41, frameId: 0 };
  const draftId = 'retained';
  const key = createSessionDraftStorageKey({ mode: 'video', pageKey, draftId });
  const captures = [{ kind: 'timestamp', id: captureId, screenshotRef: { ...ref } }];
  const attempt = createSessionExportAttempt(sessionExportSnapshotId({ captures }));
  const draft: import('@shared/sessionDrafts').SessionDraftSaveRequest['draft'] = {
    mode: 'video',
    pageUrl,
    pageTitle: 'Slope',
    draftId,
    payload: {
      captures,
      exportAttempt: { ...attempt, rebuild: 'video-v1' }
    }
  };
  const saved = await store.save(
    { operation: 'save', draft, key, requestId: 'first', expectedRevision: null },
    owner
  );
  expect(saved.outcome).toBe('saved');
  if (saved.outcome !== 'saved' || !saved.envelope) throw Error('expected stored attempt');
  expect(readSessionExportAttempt(saved.envelope.payload.exportAttempt)).toEqual({
    ...attempt,
    rebuild: 'video-v1'
  });
  const oldPage = createBackgroundVideoScreenshotCacheHandler(
    { local },
    { now: () => BASE_TIME, withScreenshotReferences: store.withScreenshotReferences },
    { blobStore }
  );
  expect(
    await oldPage({ type: 'AIIOB_VIDEO_SCREENSHOT_CACHE', operation: 'removeMany', refs: [ref] })
  ).toEqual({ success: true, operation: 'removeMany' });
  expect(blobStore.peek(ref.key)?.id).toBe(ref.id);
  await client.removeMany([ref]);
  expect.soft(blobStore.peek(ref.key)?.id).toBe(ref.id);
  const result = await store.releaseLease(
    { operation: 'releaseLease', key, expectedRevision: 1, leaseId: 'lease', requestId: 'release' },
    owner
  );
  expect(result.outcome).toBe('released');
  await client.remove(ref);
  expect.soft(blobStore.peek(ref.key)?.id).toBe(ref.id);
  const claim = await store.selectAndClaim(
    { operation: 'selectAndClaim', pageUrl, mode: 'video', requestId: 'claim' },
    owner
  );
  expect(claim.outcome).toBe('claimed');
  if (claim.outcome !== 'claimed' || !claim.envelope) throw Error('expected retained owner');
  const updated = await store.save(
    {
      operation: 'save',
      key,
      expectedRevision: claim.envelope.revision,
      leaseId: 'lease',
      requestId: 'drop-reference',
      draft: { ...draft, payload: { captures: [] } }
    },
    owner
  );
  expect(updated.outcome).toBe('saved');
  await client.removeMany([ref]);
  expect(blobStore.peek(ref.key)).toBeNull();
});

it('protects a referenced legacy frame across expiry, migration and final release', async () => {
  const local = new MemoryStorageArea();
  const ref = requireSavedRef(
    await createVideoScreenshotCacheRepository(local, {
      now: () => BASE_TIME,
      ttlMs: 10
    }).save({
      pageKey: 'page-x',
      captureId: 'cap',
      screenshot: createScreenshot('legacy', 'original')
    })
  );
  const blobStore = new MemoryBlobStore();
  const references = new Set([ref.key]);
  const client = createVideoScreenshotCacheClientRepository({
    messaging: createClientMessaging(
      createBackgroundVideoScreenshotCacheHandler(
        { local },
        { now: () => ref.expiresAt + 1, withScreenshotReferences: (run) => run(references) },
        { blobStore }
      )
    )
  });
  const migrated = await client.load(ref);
  expect(await migrated?.content?.blob.text()).toBe('original');
  await client.removeMany([ref]);
  expect(await (await client.load(ref))?.content?.blob.text()).toBe('original');
  references.clear();
  await client.removeMany([ref]);
  expect(blobStore.peek(ref.key)).toBeNull();
  expect(await local.get(ref.key)).toBeUndefined();
});
