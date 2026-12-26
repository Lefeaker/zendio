import type { VideoCapture, VideoTimestampCapture } from '../types';
import { detectVideoIdentity } from '../utils';

function partNumber(url: URL) {
  const value = url.searchParams.get('p');
  return value && /^\d{1,4}$/u.test(value) ? Number(value) || undefined : undefined;
}

const partList = '#multi_page .cur-list, .video-pod__list, .video-episode-card__entry';

export function addsBilibiliParts(record: MutationRecord) {
  // Text changes (e.g. a clock) cannot introduce a new part.
  return Array.from(record.addedNodes).some(
    (node) =>
      node instanceof Element &&
      (node.closest(partList) || (node.childElementCount > 0 && node.querySelector(partList)))
  );
}

// A position within a collection is not necessarily a part of this BV.
// A bare p=1 also occurs on single videos.
export function currentBilibiliPart(doc: Document, url: URL): number | undefined {
  const explicit = partNumber(url);
  if (explicit && explicit > 1) return explicit;
  const identity = detectVideoIdentity(url.href);
  if (identity.platform !== 'bilibili') return undefined;

  const links = doc.querySelectorAll<HTMLAnchorElement>(
    `:is(${partList}) a[href], a.video-episode-card__entry[href]`
  );
  let multiple = false;
  let activePart: number | undefined;
  for (const link of Array.from(links)) {
    const target = detectVideoIdentity(link.href);
    if (target.storageKey !== identity.storageKey) continue;
    const part = partNumber(new URL(target.canonicalUrl));
    if (part && part > 1) multiple = true;
    if (
      link.closest(
        'li.on, .video-pod__item.active, .video-episode-card__entry.is-active, [aria-current="true"]'
      )
    )
      activePart = part ?? 1;
  }
  if (multiple) return explicit ?? activePart ?? 1;

  // Older players expose only the selected zero-based index. Never apply
  // that fallback to cards with links to separately identified videos.
  if (
    !explicit &&
    !doc.querySelector(
      '.video-episode-card__entry a[href], a[href] .video-episode-card__entry, a.video-episode-card__entry[href]'
    )
  ) {
    const index = doc.querySelector<HTMLElement>('.video-episode-card__entry.is-active[data-index]')
      ?.dataset.index;
    if (index && /^[1-9]\d{0,3}$/u.test(index) && Number(index) < 9999) return Number(index) + 1;
  }
  return undefined;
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

export function unavailableScreenshotPart(capture: VideoTimestampCapture, currentPart?: number) {
  if (!currentPart || capture.screenshot || capture.screenshotRequested) return undefined;
  const part = timestampPart(capture) ?? 1;
  return currentPart === part ? undefined : part;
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
