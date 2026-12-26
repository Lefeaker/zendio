import type { VideoCapture, VideoTimestampCapture } from '../types';
import { detectVideoIdentity } from '../utils';

function partNumber(url: URL) {
  const value = url.searchParams.get('p');
  return value && /^\d{1,4}$/u.test(value) ? Number(value) || undefined : undefined;
}

const partList = '#multi_page .cur-list, .video-pod__list, .video-episode-card__entry';

export function addsBilibiliParts(record: MutationRecord) {
  // A late selection counter can be a text-only update. Exclude unrelated
  // clocks, comment text and other high-frequency player updates.
  if (
    record.target instanceof Element &&
    record.target.classList.contains('amt') &&
    record.target.matches('.video-pod__header .amt')
  )
    return true;
  return Array.from(record.addedNodes).some(
    (node) =>
      node instanceof Element &&
      (node.closest(partList) || (node.childElementCount > 0 && node.querySelector(partList)))
  );
}

interface EpisodeSelection {
  part: number;
  total: number;
  list: Element;
}

export function selectedBilibiliEpisode(doc: Document): EpisodeSelection | undefined {
  const list = doc.querySelector('.video-pod__list.multip');
  if (!list || list.querySelector('a[href]')) return;
  const counter = list.closest('.video-pod')?.querySelector('.video-pod__header .amt')?.textContent;
  const match = counter?.trim().match(/^[（(]?\s*(\d{1,4})\s*\/\s*(\d{1,4})\s*[）)]?$/u);
  if (!match) return;
  const part = Number(match[1]);
  const total = Number(match[2]);
  if (total <= 1 || part < 1 || part > total) return;
  return { part, total, list };
}

function episodeSeconds(item: Element) {
  const duration = item.querySelector('.duration')?.textContent?.trim();
  if (!duration || !/^(?:\d+:){1,2}\d{2}$/u.test(duration)) return undefined;
  return duration.split(':').reduce((seconds, n) => seconds * 60 + Number(n), 0);
}

// A counter is an indication of the target, not the identity of the active
// row. Require a complete, ordered list before associating its key with Pn.
export function episodeAtPosition(selection: EpisodeSelection, duration: number) {
  const { part, total, list } = selection;
  const items = Array.from(list.querySelectorAll<HTMLElement>('.video-pod__item'));
  const active = items.filter((item) => item.classList.contains('active'));
  if (active.length !== 1) return;
  const item = active[0];
  const key = item.dataset.key;
  const seconds = episodeSeconds(item);
  const complete = items.length === total;
  const conflict = complete && items[part - 1] !== item;
  const keys = new Set<string>();
  const aligned =
    complete &&
    !conflict &&
    items.every((row) => {
      const cid = row.dataset.key;
      if (!cid || !/^\d+$/u.test(cid) || keys.has(cid)) return false;
      keys.add(cid);
      return true;
    });

  // A MediaSource duration can only corroborate an item when it
  // distinguishes that row from every other part of the same video.
  const uniqueDuration =
    aligned &&
    Number.isInteger(duration) &&
    duration === seconds &&
    items.every((row) => {
      if (row === item) return true;
      const other = episodeSeconds(row);
      return other !== undefined && other !== duration;
    });
  return { key, seconds, aligned, uniqueDuration, conflict };
}

// A position within a collection is not necessarily a part of this BV.
// A bare p=1 also occurs on single videos.
export function currentBilibiliPart(doc: Document, url: URL): number | undefined {
  const explicit = partNumber(url);
  if (explicit && explicit > 1) return explicit;
  const identity = detectVideoIdentity(url.href);
  if (identity.platform !== 'bilibili') return undefined;

  // Current linkless players expose the active page and total above the
  // list. The multip marker distinguishes parts from a multi-BV collection.
  const selected = selectedBilibiliEpisode(doc);
  if (selected) return explicit ?? selected.part;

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

export function timestampPart(capture: VideoTimestampCapture): number | undefined {
  if (!capture.url.includes('p=')) return undefined;
  const identity = detectVideoIdentity(capture.url);
  return identity.platform === 'bilibili' ? partNumber(new URL(identity.canonicalUrl)) : undefined;
}

// Only the session that recorded an unmarked timestamp can attest to
// continuous playback. This permission must not survive serialization.
const liveUnmarked = new WeakSet<VideoTimestampCapture>();
export class UnmarkedTimestamps {
  private readonly rows = new Set<VideoTimestampCapture>();

  remember(row: VideoTimestampCapture) {
    this.rows.add(row);
    liveUnmarked.add(row);
  }

  detach() {
    for (const row of this.rows) liveUnmarked.delete(row);
  }

  release(part?: number) {
    const changed = this.rows.size > 0 && part !== undefined;
    for (const row of this.rows) {
      liveUnmarked.delete(row);
      if (part) {
        const url = new URL(row.url);
        url.searchParams.set('p', String(part));
        row.url = url.href;
      }
    }
    this.rows.clear();
    return changed;
  }
}

// Missing historical part evidence must not turn into P1 on navigation.
export function timestampParts(captures: VideoTimestampCapture[], currentPart?: number) {
  const parts = captures.map(timestampPart);
  if (currentPart || parts.some(Boolean)) {
    captures.forEach((capture, i) => {
      if (!parts[i] && detectVideoIdentity(capture.url).platform === 'bilibili') parts[i] = 0;
    });
  }
  return parts;
}

// A seek or frame capture always uses the video currently loaded in the player.
export function playingPart(doc: Document) {
  if (!doc.location || !/(^|\.)bilibili\.com$/u.test(doc.location.hostname)) return undefined;
  return currentBilibiliPart(doc, new URL(doc.location.href));
}

export function unavailableScreenshotPart(
  capture: VideoTimestampCapture,
  currentPart?: number
): number | '?' | undefined {
  if (capture.screenshot || capture.screenshotRequested || belongsToPart(capture, currentPart))
    return undefined;
  return timestampPart(capture) ?? '?';
}

export function belongsToPart(capture: VideoTimestampCapture, part?: number) {
  if (part) return timestampPart(capture) === part;
  return (
    liveUnmarked.has(capture) ||
    !/bilibili\.com/iu.test(capture.url) ||
    detectVideoIdentity(capture.url).platform !== 'bilibili'
  );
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
