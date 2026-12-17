import { REST_WRITE_TIMEOUT_MS } from '../../shared/interfaces/restClient';
import { LocalVaultWritePreparationError } from '../interfaces/fileSystemAccess';
import type {
  ChooseLocalVaultDirectoryOptions,
  FileSystemAccessService,
  LocalVaultDirectorySelection,
  LocalVaultPermissionState,
  WriteLocalVaultFileOptions
} from '../interfaces/fileSystemAccess';
import {
  chooseLocalVaultDirectory,
  deleteDirectoryHandle,
  ensureLocalVaultPermission,
  getShowDirectoryPicker,
  isLocalVaultStorageAvailable,
  queryLocalVaultPermission,
  matchesLocalVaultFile,
  writeLocalVaultFile
} from './localVaultCore';
import {
  ensureLocalVaultOffscreenDocument,
  writeLocalVaultFileInOffscreen
} from './localVaultOffscreenClient';

export const chromeFileSystemAccessService: FileSystemAccessService = {
  matchesFile: matchesLocalVaultFile,
  isSupported(): boolean {
    // Privacy policies can throw on property access, before any picker opens.
    try {
      return isLocalVaultStorageAvailable() && getShowDirectoryPicker() !== undefined;
    } catch {
      return false;
    }
  },

  async chooseDirectory(
    options: ChooseLocalVaultDirectoryOptions = {}
  ): Promise<LocalVaultDirectorySelection> {
    const selection = await chooseLocalVaultDirectory(options);
    void ensureLocalVaultOffscreenDocument().catch((error) => {
      console.warn('[fileSystemAccess] Failed to start local vault offscreen writer:', error);
    });
    return selection;
  },

  async queryPermission(folderId: string): Promise<LocalVaultPermissionState> {
    return queryLocalVaultPermission(folderId);
  },

  async ensurePermission(folderId: string): Promise<LocalVaultPermissionState> {
    return ensureLocalVaultPermission(folderId);
  },

  async writeFile(options: WriteLocalVaultFileOptions): Promise<string | void> {
    const bounded = {
      ...options,
      deadlineAt: options.deadlineAt ?? Date.now() + REST_WRITE_TIMEOUT_MS
    };
    try {
      return await writeLocalVaultFile(bounded);
    } catch (directError) {
      if (!(directError instanceof LocalVaultWritePreparationError)) throw directError;
      try {
        return await writeLocalVaultFileInOffscreen(bounded);
      } catch (offscreenError) {
        throw new Error(
          `Local vault write failed. Direct writer: ${formatError(directError)}; offscreen writer: ${formatError(offscreenError)}`
        );
      }
    }
  },

  async removeDirectory(folderId: string): Promise<void> {
    if (!isLocalVaultStorageAvailable()) {
      return;
    }
    await deleteDirectoryHandle(folderId);
  }
};

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
