import type { VideoCapture, VideoTimestampCapture } from '../types';
import { detectVideoIdentity } from '../utils';

function partNumber(url: URL) {
  const value = url.searchParams.get('p');
  return value && /^\d{1,4}$/u.test(value) ? Number(value) || undefined : undefined;
}

// The first part often has no query string. A playlist of different BVs
// is not evidence that the current video has multiple parts.
export function currentBilibiliPart(doc: Document, url: URL): number | undefined {
  const explicit = partNumber(url);
  if (explicit) return explicit;
  const active = doc.querySelector<HTMLElement>('.video-episode-card__entry.is-active[data-index]');
  const index = active?.dataset.index;
  if (index && /^\d{1,4}$/u.test(index) && Number(index) < 9999) {
    if (
      Number(index) > 0 ||
      doc.querySelectorAll('.video-episode-card__entry[data-index]').length > 1
    )
      return Number(index) + 1;
  }

  const list = doc.querySelector('#multi_page .cur-list, .video-pod__list');
  if (!list) return undefined;
  const identity = detectVideoIdentity(url.href);
  if (!identity.videoId) return undefined;
  let first: number | undefined;
  const links = list.querySelectorAll<HTMLAnchorElement>('a[href*="p="]');
  for (const link of Array.from(links)) {
    const target = detectVideoIdentity(link.href);
    if (target.storageKey !== identity.storageKey) continue;
    const part = partNumber(new URL(target.canonicalUrl));
    if (!part) continue;
    if (link.closest('li.on, .video-pod__item.active, [aria-current="true"]')) return part;
    if (part > 1) first = 1;
  }
  return first;
}

function timestampPart(capture: VideoTimestampCapture): number | undefined {
  if (!capture.url.includes('p=')) return undefined;
  const identity = detectVideoIdentity(capture.url);
  return identity.platform === 'bilibili' ? partNumber(new URL(identity.canonicalUrl)) : undefined;
}

// Earlier records from the same session may predate the part list loading.
export function timestampParts(captures: VideoTimestampCapture[], currentPart?: number) {
  const parts = captures.map(timestampPart);
  if (currentPart || parts.some(Boolean)) {
    captures.forEach((capture, i) => {
      if (!parts[i] && detectVideoIdentity(capture.url).platform === 'bilibili') parts[i] = 1;
    });
  }
  return parts;
}

// A seek or frame capture always uses the video currently loaded in the player.
export function playingPart(doc: Document) {
  if (!doc.location || !/(^|\.)bilibili\.com$/u.test(doc.location.hostname)) return undefined;
  return currentBilibiliPart(doc, new URL(doc.location.href)) ?? 1;
}

export function belongsToPart(capture: VideoTimestampCapture, part: number) {
  return (timestampPart(capture) ?? 1) === part;
}

export function sortByPartAndTime<T extends VideoCapture>(captures: T[]): T[] {
  const parts = new Map(
    captures.map((c) => [c, c.kind === 'timestamp' ? (timestampPart(c) ?? 1) : 1])
  );
  return captures.sort(
    (a, b) =>
      (parts.get(a) ?? 1) - (parts.get(b) ?? 1) ||
      (a.timeSec ?? Number.MAX_SAFE_INTEGER) - (b.timeSec ?? Number.MAX_SAFE_INTEGER) ||
      a.createdAt - b.createdAt
  );
}
