import { truncateFileNamePart, FILE_NAME_SEGMENT_LIMIT } from './fileName';

export function allocatedName(name: string, index: number): string {
  if (!index) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  const suffix = ' (' + index + ')' + extension;
  return truncateFileNamePart(stem, FILE_NAME_SEGMENT_LIMIT - suffix.length) + suffix;
}

export function matchesAllocatedPath(requested: string, actual: string): boolean {
  if (requested === actual) return true;
  const cut = requested.lastIndexOf('/') + 1;
  const suffix = / \(([1-9]\d*)\)(?:\.[^./]*)?$/u.exec(actual);
  return Boolean(
    suffix &&
    requested.slice(0, cut) + allocatedName(requested.slice(cut), Number(suffix[1])) === actual
  );
}
