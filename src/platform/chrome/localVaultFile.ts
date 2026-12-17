import { allocatedName } from '../../shared/paths/allocatedName';
import type { ActiveRequest } from '../../shared/utils/requestDeadline';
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
  values?(): AsyncIterableIterator<FileSystemHandle>;
  queryPermission?(descriptor?: PermissionMode): Promise<FileSystemPermissionState>;
  requestPermission?(descriptor?: PermissionMode): Promise<FileSystemPermissionState>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FileSystemDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandleLike>;
}
// File System Access has no exclusive create. Hold the extension-wide lock only
// through lookup + creation so aliases of the same folder cannot race each other.
export async function allocateNote(
  directory: FileSystemDirectoryHandleLike,
  name: string,
  request: ActiveRequest
) {
  const allocate = async () => {
    for (let index = 0; ; index++) {
      request.check();
      const candidate = allocatedName(name, index);
      try {
        await directory.getFileHandle(candidate, { create: false });
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
        request.check();
        return {
          name: candidate,
          handle: await directory.getFileHandle(candidate, { create: true })
        };
      }
    }
  };
  return globalThis.navigator?.locks
    ? navigator.locks.request('zendio-local-note-allocation', { signal: request.signal }, allocate)
    : allocate();
}

export async function checkDirectoryAccess(
  handle: FileSystemDirectoryHandleLike,
  permission: FileSystemPermissionState
) {
  if (permission === 'granted' && handle.values) {
    // Permission can outlive the directory. Probe at most one entry, without writing.
    try {
      const iterator = handle.values();
      try {
        await iterator.next();
      } finally {
        await iterator.return?.();
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return 'missing';
      throw error;
    }
  }
  return permission;
}
