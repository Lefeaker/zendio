import { expect, vi } from 'vitest';
import type {
  EnumerableStorageAreaService,
  StorageValueMap
} from '../../../src/platform/interfaces/storage';
import {
  createSessionDraftStore,
  type SessionDraftStore
} from '../../../src/background/services/sessionDraftStore';
import {
  createSessionDraftIndex,
  createSessionDraftPageKey,
  createSessionDraftStorageKey,
  SESSION_DRAFT_INDEX_KEY,
  type SessionDraftOwnerLivenessProbe,
  type SessionDraftSaveRequest,
  type SessionDraftTrustedOwnerContext,
  type SessionDraftEnvelope
} from '@shared/sessionDrafts';

export const BASE_TIME = 4_000_000;
export const COLLIDING_PAGE_URLS: readonly [string, string] = [
  'https://example.com/reader/1ctg9w7-1jx99je',
  'https://example.com/reader/1d2u5vn-q239ae'
];
export const OWNER: SessionDraftTrustedOwnerContext = { tabId: 7, frameId: 0, windowId: 2 };
export const FOREIGN_OWNER: SessionDraftTrustedOwnerContext = { tabId: 8, frameId: 0 };

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise: ((value: T) => void) | undefined;

  constructor() {
    this.promise = new Promise((resolve) => {
      this.resolvePromise = resolve;
    });
  }

  resolve(value: T): void {
    const resolve = this.resolvePromise;
    if (!resolve) throw new Error('Deferred already settled.');
    this.resolvePromise = undefined;
    resolve(value);
  }
}

export class FakeEnumerableStorage {
  readonly values: StorageValueMap;
  readonly setManyAttempts: StorageValueMap[] = [];
  readonly removeAttempts: string[][] = [];
  readonly area: EnumerableStorageAreaService;
  getAllCalls = 0;
  private setManyGate: Deferred<void> | undefined;
  private rejectBeforeSetMany = false;
  private rejectAfterSetMany = false;
  private rejectBeforeRemove = false;
  private rejectSetManyAfterRemove = false;

  constructor(initial: StorageValueMap = { [SESSION_DRAFT_INDEX_KEY]: createSessionDraftIndex() }) {
    this.values = structuredClone(initial);
    this.area = {
      get: <T>(key: string): Promise<T | undefined> =>
        Promise.resolve(this.values[key] as T | undefined),
      getMany: async <T>(keys: string[]): Promise<Record<string, T | undefined>> => {
        const values: Record<string, T | undefined> = {};
        for (const key of keys) values[key] = await this.area.get<T>(key);
        return values;
      },
      getAll: (): Promise<StorageValueMap> => {
        this.getAllCalls += 1;
        return Promise.resolve(structuredClone(this.values));
      },
      set: <T>(key: string, value: T): Promise<void> => {
        this.values[key] = value;
        return Promise.resolve();
      },
      setMany: async <T>(entries: Record<string, T>): Promise<void> => {
        this.setManyAttempts.push(structuredClone(entries));
        const gate = this.setManyGate;
        this.setManyGate = undefined;
        if (gate) await gate.promise;
        if (this.rejectBeforeSetMany) {
          this.rejectBeforeSetMany = false;
          throw new Error('setMany rejected before commit');
        }
        Object.assign(this.values, entries);
        if (this.rejectAfterSetMany) {
          this.rejectAfterSetMany = false;
          throw new Error('setMany response lost after commit');
        }
      },
      remove: (keyOrKeys: string | string[]): Promise<void> => {
        const keys = Array.isArray(keyOrKeys) ? [...keyOrKeys] : [keyOrKeys];
        this.removeAttempts.push(keys);
        if (this.rejectBeforeRemove) {
          this.rejectBeforeRemove = false;
          return Promise.reject(new Error('remove rejected before mutation'));
        }
        for (const key of keys) delete this.values[key];
        if (this.rejectSetManyAfterRemove) {
          this.rejectSetManyAfterRemove = false;
          this.rejectBeforeSetMany = true;
        }
        return Promise.resolve();
      },
      clear: (): Promise<void> => {
        for (const key of Object.keys(this.values)) delete this.values[key];
        return Promise.resolve();
      },
      watchKey: () => () => undefined,
      watchAll: () => () => undefined
    };
  }

  deferNextSetMany(): Deferred<void> {
    const gate = new Deferred<void>();
    this.setManyGate = gate;
    return gate;
  }

  failNextSetManyBeforeCommit(): void {
    this.rejectBeforeSetMany = true;
  }

  failNextSetManyAfterCommit(): void {
    this.rejectAfterSetMany = true;
  }

  failNextRemoveBeforeMutation(): void {
    this.rejectBeforeRemove = true;
  }

  failNextSetManyAfterRemove(): void {
    this.rejectSetManyAfterRemove = true;
  }
}

export function saveRequest(
  draftId: string,
  requestId: string,
  options: {
    expectedRevision?: number;
    leaseId?: string;
    payload?: Record<string, string>;
    pageUrl?: string;
  } = {}
): SessionDraftSaveRequest {
  const pageUrl = options.pageUrl ?? `https://example.com/${draftId}`;
  const pageKey = createSessionDraftPageKey('reader', pageUrl);
  return {
    operation: 'save',
    requestId,
    key: createSessionDraftStorageKey({ mode: 'reader', pageKey, draftId }),
    expectedRevision: options.expectedRevision ?? null,
    ...(options.leaseId ? { leaseId: options.leaseId } : {}),
    draft: {
      draftId,
      mode: 'reader',
      pageUrl,
      pageTitle: `Draft ${draftId}`,
      payload: options.payload ?? { text: draftId }
    }
  };
}

export function createStoreHarness(
  storage = new FakeEnumerableStorage(),
  probe: SessionDraftOwnerLivenessProbe = vi.fn<SessionDraftOwnerLivenessProbe>(() =>
    Promise.resolve('inactive')
  )
): {
  store: SessionDraftStore;
  storage: FakeEnumerableStorage;
  probe: SessionDraftOwnerLivenessProbe;
  setNow(value: number): void;
} {
  let now = BASE_TIME;
  let leaseSequence = 0;
  const created = createSessionDraftStore(storage.area, {
    ownerLivenessProbe: probe,
    now: () => now,
    createLeaseId: () => `lease-${++leaseSequence}`
  });
  if (!created.ok) throw new Error(created.code);
  return {
    store: created.store,
    storage,
    probe,
    setNow: (value) => {
      now = value;
    }
  };
}

export function expectSaved(
  result: Awaited<ReturnType<SessionDraftStore['save']>>
): SessionDraftEnvelope {
  expect(result.outcome).toBe('saved');
  if (result.outcome !== 'saved' || !result.envelope) {
    throw new Error(`Expected saved envelope, received ${result.outcome}.`);
  }
  return result.envelope;
}
