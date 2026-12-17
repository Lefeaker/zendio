import { receiptPath, type ClipSaveResult } from '../../shared/types/clipResult';
import type { UserVisibleMessageDescriptor } from '../../shared/i18n/userVisibleMessageDescriptor';

export type SupportProgressVariant = 'progress' | 'success' | 'failure' | 'warning';

export interface SupportProgressUpdate {
  value: number;
  label?: string;
  message?: UserVisibleMessageDescriptor;
  variant?: SupportProgressVariant;
  receipt?: { savedPath: string; vaultName?: string; onVideo?: boolean };
}

export type SupportProgressReporter = (progress: SupportProgressUpdate) => void;

export function videoSaveReceipt(
  result: Extract<ClipSaveResult, { success: true }>
): SupportProgressUpdate['receipt'] {
  if (!result.filePath) return undefined;
  return {
    savedPath: receiptPath(result.filePath),
    onVideo: true,
    ...(result.destinationLabel && { vaultName: result.destinationLabel })
  };
}
