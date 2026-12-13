import { truncateFileNamePart } from './paths/fileName';

export function toDownloadsFilename(resolvedPath: string): string {
  return sanitizeDownloadsPathSegment(
    resolvedPath
      .split(/[\\/]+/)
      .map((segment) => segment.trim())
      .filter(Boolean)
      .at(-1),
    'note.md'
  );
}

export function sanitizeDownloadsPathSegment(
  segment: string | undefined,
  fallback: string
): string {
  const safeSegment = segment
    ? truncateFileNamePart(segment.trim().replace(/[\\/:*?"<>|]/g, '_')).trim()
    : undefined;
  return !safeSegment || safeSegment === '.' || safeSegment === '..' ? fallback : safeSegment;
}
