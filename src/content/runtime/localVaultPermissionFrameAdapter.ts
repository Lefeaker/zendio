import { ensureLocalVaultPermission } from '../../platform/chrome/localVaultCore';
import type { FileSystemAccessService } from '../../platform/interfaces/fileSystemAccess';

export type LocalVaultPermissionService = Pick<FileSystemAccessService, 'ensurePermission'>;

export function resolveLocalVaultPermissionService(): LocalVaultPermissionService {
  return { ensurePermission: ensureLocalVaultPermission };
}
