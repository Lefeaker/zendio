import { truncateFileNamePart, FILE_NAME_SEGMENT_LIMIT } from '../../shared/paths/fileName';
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
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    for (let index = 0; ; index++) {
      request.check();
      const suffix = ' (' + index + ')' + extension;
      const candidate =
        index === 0
          ? name
          : truncateFileNamePart(stem, FILE_NAME_SEGMENT_LIMIT - suffix.length) + suffix;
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
