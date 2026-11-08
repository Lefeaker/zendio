export const FILE_NAME_SEGMENT_LIMIT = 180;
export const NOTE_TITLE_LIMIT = FILE_NAME_SEGMENT_LIMIT - '.md'.length;

/** Keep the existing filename budget without splitting a Unicode surrogate pair. */
export function truncateFileNamePart(value: string, limit = FILE_NAME_SEGMENT_LIMIT): string {
  const prefix = value.slice(0, Math.max(0, limit));
  const last = prefix.charCodeAt(prefix.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? prefix.slice(0, -1) : prefix;
}
