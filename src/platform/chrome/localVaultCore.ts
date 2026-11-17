import type {
  LocalVaultDirectorySelection,
  LocalVaultPermissionState
} from '../interfaces/fileSystemAccess';
import {
  LocalVaultWritePreparationError,
  type MatchLocalVaultFileOptions
} from '../interfaces/fileSystemAccess';
import {
  withRequestDeadline,
  type ActiveRequest,
  type RequestDeadlineOptions
} from '../../shared/utils/requestDeadline';
import { REST_WRITE_TIMEOUT_MS } from '../../shared/interfaces/restClient';
import { matchesAttachmentContent } from '../../shared/attachments/attachmentContentVerification';
import { normalizeVaultRelativePath } from '../../shared/paths/vaultRelativePath';
import { normalizeLocalFolderWritePath } from '../../shared/paths/vaultWritePath';
import { isObjectRecord } from '../../shared/guards/object';
import {
  openIndexedDb,
  requestToPromise,
  runIndexedDbTransaction
} from '../../shared/storage/indexedDbLifecycle';
import {
  assertIndexedDbNameList,
  assertIndexedDbObjectStore,
  ensureIndexedDbObjectStore,
  type IndexedDbObjectStoreSchema,
  type IndexedDbObjectStore,
  type IndexedDbRequest,
  type OpenIndexedDbOptions
} from '../../shared/storage/indexedDbTypes';

export type PermissionMode = { mode: 'readwrite' };
export type FileSystemPermissionState = 'granted' | 'prompt' | 'denied';
export interface FileSystemWritableFileStreamLike {
  write(data: string | Blob | ArrayBuffer | Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}
export interface FileSystemFileHandleLike {
  createWritable(): Promise<FileSystemWritableFileStreamLike>;
  getFile?(): Promise<Blob>;
}
export interface FileSystemDirectoryHandleLike {
  name: string;
  queryPermission?(descriptor?: PermissionMode): Promise<FileSystemPermissionState>;
  requestPermission?(descriptor?: PermissionMode): Promise<FileSystemPermissionState>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FileSystemDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandleLike>;
}
export interface StoredDirectoryHandle {
  id: string;
  name: string;
  handle: FileSystemDirectoryHandleLike;
}
export type ShowDirectoryPicker = (options?: {
  id?: string;
  mode?: 'read' | 'readwrite';
  startIn?: string;
}) => Promise<FileSystemDirectoryHandleLike>;
export interface LocalVaultWritePathPolicy {
  selectedVaultName?: string;
}

const DB_NAME = 'ai2ob-local-vault-folders';
const STORE_NAME = 'folders';
const LOCAL_VAULT_STORE_SCHEMA: IndexedDbObjectStoreSchema = {
  name: STORE_NAME,
  keyPath: 'id',
  autoIncrement: false
};
export const LOCAL_VAULT_PERMISSION: PermissionMode = { mode: 'readwrite' };

export function getShowDirectoryPicker(): ShowDirectoryPicker | undefined {
  const candidate = (globalThis as unknown as { showDirectoryPicker?: ShowDirectoryPicker })
    .showDirectoryPicker;
  return typeof candidate === 'function' ? candidate : undefined;
}

export function isLocalVaultStorageAvailable(): boolean {
  return typeof globalThis.indexedDB !== 'undefined';
}
export function createFolderId(): string {
  const cryptoLike = globalThis.crypto;
  if (cryptoLike && typeof cryptoLike.randomUUID === 'function') {
    return cryptoLike.randomUUID();
  }
  return `local-vault-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const LOCAL_VAULT_DATABASE_OPTIONS: OpenIndexedDbOptions = {
  name: DB_NAME,
  version: 1,
  migrations: [
    {
      fromVersion: 0,
      toVersion: 1,
      migrate: ({ database, transaction }) => {
        const store = ensureIndexedDbObjectStore(database, transaction, LOCAL_VAULT_STORE_SCHEMA);
        assertIndexedDbNameList(store.indexNames, [], 'Local Vault index');
      }
    }
  ],
  validate: (database) => {
    assertIndexedDbNameList(database.objectStoreNames, [STORE_NAME], 'Local Vault object store');
    return runIndexedDbTransaction(database, STORE_NAME, 'readonly', (transaction) => {
      const store = assertIndexedDbObjectStore(transaction, LOCAL_VAULT_STORE_SCHEMA);
      assertIndexedDbNameList(store.indexNames, [], 'Local Vault index');
    });
  }
};

async function withStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IndexedDbObjectStore) => IndexedDbRequest<T>
): Promise<T> {
  const db = await openIndexedDb(LOCAL_VAULT_DATABASE_OPTIONS);
  try {
    return await runIndexedDbTransaction(db, STORE_NAME, mode, (transaction) =>
      requestToPromise(
        operation(transaction.objectStore(STORE_NAME)),
        'Local vault folder database request failed.'
      )
    );
  } finally {
    db.close();
  }
}

export async function putDirectoryHandle(entry: StoredDirectoryHandle): Promise<void> {
  await withStore('readwrite', (store) => store.put(entry));
}
export async function getDirectoryHandle(folderId: string): Promise<StoredDirectoryHandle | null> {
  const entry = await withStore('readonly', (store) => store.get(folderId));
  return isStoredDirectoryHandle(entry) ? entry : null;
}
export async function deleteDirectoryHandle(folderId: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(folderId));
}

function isStoredDirectoryHandle(value: object | undefined): value is StoredDirectoryHandle {
  return (
    isObjectRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    isObjectRecord(value.handle)
  );
}

export async function ensureReadWritePermission(
  handle: FileSystemDirectoryHandleLike,
  request?: ActiveRequest
): Promise<LocalVaultPermissionState> {
  request?.check();
  const queried = await handle.queryPermission?.(LOCAL_VAULT_PERMISSION);
  request?.check();
  if (queried === 'granted') return queried;
  const requested = await handle.requestPermission?.(LOCAL_VAULT_PERMISSION);
  request?.check();
  if (requested === 'granted') return requested;
  return requested ?? queried ?? 'denied';
}

function normalizeRelativePath(filePath: string, policy: LocalVaultWritePathPolicy = {}): string[] {
  if (policy.selectedVaultName?.trim()) {
    return normalizeLocalFolderWritePath(filePath, policy).path.split('/');
  }
  return normalizeVaultRelativePath(filePath).split('/');
}

export async function chooseLocalVaultDirectory(options: {
  suggestedName?: string | undefined;
}): Promise<LocalVaultDirectorySelection> {
  const picker = getShowDirectoryPicker();
  if (!picker || !isLocalVaultStorageAvailable()) {
    throw new Error('File System Access API is not available in this browser.');
  }
  const handle = await picker({
    id: 'ai2ob-vault',
    mode: 'readwrite',
    ...(options.suggestedName ? { startIn: 'documents' } : {})
  });
  const permission = await ensureReadWritePermission(handle);
  if (permission !== 'granted') {
    throw new Error('Local vault folder permission was not granted.');
  }
  const entry: StoredDirectoryHandle = {
    id: createFolderId(),
    name: handle.name || options.suggestedName || 'Local Vault',
    handle
  };
  await putDirectoryHandle(entry);
  return { id: entry.id, name: entry.name };
}

export async function queryLocalVaultPermission(
  folderId: string
): Promise<LocalVaultPermissionState> {
  if (!isLocalVaultStorageAvailable()) {
    return 'unsupported';
  }
  const entry = await getDirectoryHandle(folderId);
  if (!entry) {
    return 'missing';
  }
  return entry.handle.queryPermission?.(LOCAL_VAULT_PERMISSION) ?? 'denied';
}
export async function ensureLocalVaultPermission(
  folderId: string
): Promise<LocalVaultPermissionState> {
  if (!isLocalVaultStorageAvailable()) {
    return 'unsupported';
  }
  const entry = await getDirectoryHandle(folderId);
  if (!entry) {
    return 'missing';
  }
  return ensureReadWritePermission(entry.handle);
}

export async function writeIntoDirectory(
  root: FileSystemDirectoryHandleLike,
  filePath: string,
  content: string | Blob | ArrayBuffer | Uint8Array,
  policy: LocalVaultWritePathPolicy = {},
  options: RequestDeadlineOptions = {}
): Promise<void> {
  return withRequestDeadline(REST_WRITE_TIMEOUT_MS, options, async (request) => {
    let writable: FileSystemWritableFileStreamLike | undefined;
    let writeStarted = false;
    let closed = false;
    let aborted = false;
    const abort = () => {
      if (!closed && !aborted && writable) {
        aborted = true;
        void writable.abort?.().catch(() => undefined);
      }
    };
    request.signal.addEventListener('abort', abort, { once: true });
    try {
      const parts = normalizeRelativePath(filePath, policy);
      const fileName = parts.pop();
      if (!fileName) throw new Error('Local vault file path is missing a file name.');
      let directory = root;
      for (const part of parts) {
        request.check();
        directory = await directory.getDirectoryHandle(part, { create: true });
      }
      request.check();
      const fileHandle = await directory.getFileHandle(fileName, { create: true });
      request.check();
      writable = await fileHandle.createWritable();
      request.check();
      writeStarted = true;
      await writable.write(content);
      request.check();
      await writable.close();
      closed = true;
      request.check();
    } catch (error) {
      abort();
      request.check();
      if (!writeStarted)
        throw new LocalVaultWritePreparationError(
          error instanceof Error ? error : new Error(String(error))
        );
      throw error;
    } finally {
      request.signal.removeEventListener('abort', abort);
    }
  });
}

export async function writeLocalVaultFile(
  options: RequestDeadlineOptions & {
    folderId: string;
    filePath: string;
    content: string | Blob | ArrayBuffer | Uint8Array;
  }
): Promise<void> {
  const deadlineAt = options.deadlineAt ?? Date.now() + REST_WRITE_TIMEOUT_MS;
  return withRequestDeadline(REST_WRITE_TIMEOUT_MS, { ...options, deadlineAt }, async (request) => {
    let entry: StoredDirectoryHandle | null;
    try {
      if (!isLocalVaultStorageAvailable())
        throw new Error('File System Access storage is not available.');
      entry = await getDirectoryHandle(options.folderId);
      request.check();
      if (!entry) throw new Error('Local vault folder is no longer available.');
      const permission = await ensureReadWritePermission(entry.handle, request);
      request.check();
      if (permission !== 'granted')
        throw new Error('Local vault folder permission was not granted.');
    } catch (error) {
      request.check();
      throw new LocalVaultWritePreparationError(
        error instanceof Error ? error : new Error(String(error))
      );
    }
    await writeIntoDirectory(
      entry.handle,
      options.filePath,
      options.content,
      {},
      { signal: request.signal, deadlineAt }
    );
  });
}

export async function matchesFileInDirectory(
  root: FileSystemDirectoryHandleLike,
  filePath: string,
  expected: Blob,
  request: ActiveRequest
): Promise<boolean> {
  const parts = normalizeRelativePath(filePath);
  const name = parts.pop();
  if (!name) throw new Error('LOCAL_VAULT_READ_PATH_INVALID');
  try {
    let directory = root;
    for (const part of parts) {
      request.check();
      directory = await directory.getDirectoryHandle(part, { create: false });
    }
    request.check();
    const handle = await directory.getFileHandle(name, { create: false });
    if (!handle.getFile) throw new Error('LOCAL_VAULT_READ_UNAVAILABLE');
    const file = await handle.getFile();
    request.check();
    return (
      file.size === expected.size &&
      (await matchesAttachmentContent(expected, file.stream(), request))
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return false;
    throw error;
  }
}

export async function matchesLocalVaultFile(options: MatchLocalVaultFileOptions): Promise<boolean> {
  return withRequestDeadline(REST_WRITE_TIMEOUT_MS, options, async (request) => {
    if (!isLocalVaultStorageAvailable()) throw new Error('LOCAL_VAULT_READ_UNAVAILABLE');
    const entry = await getDirectoryHandle(options.folderId);
    request.check();
    if (!entry) return false;
    const permission = await entry.handle.queryPermission?.(LOCAL_VAULT_PERMISSION);
    request.check();
    if (permission !== 'granted')
      throw new DOMException('LOCAL_VAULT_READ_PERMISSION', 'NotAllowedError');
    return matchesFileInDirectory(entry.handle, options.filePath, options.expected, request);
  });
}
