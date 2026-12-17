import type { RequestDeadlineOptions } from '../../shared/utils/requestDeadline';

export type LocalVaultPermissionState = 'granted' | 'prompt' | 'denied' | 'missing' | 'unsupported';

export interface LocalVaultDirectorySelection {
  id: string;
  name: string;
}

export interface ChooseLocalVaultDirectoryOptions {
  suggestedName?: string | undefined;
}

export interface WriteLocalVaultFileOptions extends RequestDeadlineOptions {
  folderId: string;
  filePath: string;
  content: string | Blob | ArrayBuffer | Uint8Array;
  contentType: string;
}

export interface MatchLocalVaultFileOptions extends RequestDeadlineOptions {
  folderId: string;
  filePath: string;
  expected: Blob;
}

export interface FileSystemAccessService {
  isSupported(): boolean;
  chooseDirectory(
    options?: ChooseLocalVaultDirectoryOptions
  ): Promise<LocalVaultDirectorySelection>;
  ensurePermission(folderId: string): Promise<LocalVaultPermissionState>;
  queryPermission(folderId: string): Promise<LocalVaultPermissionState>;
  /** Returns the actual relative path if a note was renamed to avoid a collision. */
  writeFile(options: WriteLocalVaultFileOptions): Promise<string | void>;
  matchesFile(options: MatchLocalVaultFileOptions): Promise<boolean>;
  removeDirectory(folderId: string): Promise<void>;
}

/** Only failures before a write starts may use the alternate extension context. */
export class LocalVaultWritePreparationError extends Error {
  constructor(readonly cause: Error) {
    super(cause.message);
    this.name = 'LocalVaultWritePreparationError';
  }
}
