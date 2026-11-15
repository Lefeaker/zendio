import { NOTE_TITLE_LIMIT, truncateFileNamePart } from '../../../shared/paths/fileName';
import { createAnalyticsOperationId } from '../../../shared/analytics/featureTimer';

export interface ClipperExportIdentity {
  operationId: string;
  exportStartedAt: number;
}

export function createClipperExportIdentity(): ClipperExportIdentity {
  const exportStartedAt = Date.now();
  return { exportStartedAt, operationId: createAnalyticsOperationId(() => exportStartedAt) };
}

export function generateClipperTitle(
  pageTitle: string,
  now: Date,
  operationId = createAnalyticsOperationId(() => now.getTime())
): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');

  const suffix = ` ${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}-${operationId}`;
  return `${truncateFileNamePart(pageTitle, NOTE_TITLE_LIMIT - suffix.length)}${suffix}`;
}

export function formatDateTime(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');

  return `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}`;
}
