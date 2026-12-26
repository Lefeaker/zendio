import { detectVideoIdentity } from '../utils';
import { selectedBilibiliEpisode, episodeAtPosition } from './bilibiliParts';

// A video element and even its object URL can outlive a resource selection.
// Keep only the current load, including loads before the panel is opened.
const loads = new WeakMap<HTMLVideoElement, MediaLoad>();
export interface MediaLoad {
  src: string;
  stream: HTMLVideoElement['srcObject'];
  href: string;
  start: number;
  // null is reserved for more than one observed CID. No ID is undefined.
  cid?: string | null;
  inspected?: boolean;
  frameHref?: string;
  reused?: boolean;
}

function createLoad(video: HTMLVideoElement, href: string, start: number): MediaLoad {
  const load = { src: video.currentSrc, stream: video.srcObject, href, start };
  loads.set(video, load);
  return load;
}

export function recordBilibiliLoad(event: Event) {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement) || video.hasAttribute('data-aiob-frame-copy')) return;
  if (loads.get(video)?.start !== event.timeStamp)
    createLoad(video, video.ownerDocument.location.href, event.timeStamp);
}

export function mediaLoad(video: HTMLVideoElement) {
  const load = loads.get(video);
  if (load && load.src === video.currentSrc && load.stream === video.srcObject) return load;
  const doc = video.ownerDocument;
  const initial = doc.defaultView?.performance.getEntriesByType?.('navigation')[0]?.name;
  return createLoad(video, initial ?? doc.location.href, 0);
}

// MediaSource can replace the buffered contents in place without loadstart.
// Wait for a frame event on the new route before retiring the previous
// verification (including an unconfirmed one). Reuse never proves ownership.
export function recordBilibiliFrame(video: HTMLVideoElement) {
  const previous = mediaLoad(video);
  if (!previous.src.startsWith('blob:') || !decoded(video)) return;
  const href = video.ownerDocument.location.href;
  const before = previous.frameHref;
  if (!before || before === href) return;
  if (detectVideoIdentity(before).canonicalUrl === detectVideoIdentity(href).canonicalUrl) return;
  const next = createLoad(video, href, previous.start);
  // Do not replay the old load's resource history against the new selection.
  next.reused = true;
}

export function decoded(video: HTMLVideoElement) {
  if (video.src && video.src !== video.currentSrc) return false;
  return (
    video.readyState >= 2 || !(video.currentSrc || video.srcObject || video.querySelector('source'))
  );
}

function contentId(name: string) {
  return /\/(\d{6,})-\d+-\d+\.m4s(?:[?#]|$)/u.exec(name)?.[1];
}

// A Bilibili MediaSource has a blob URL. Read only completed Bilibili
// segment identifiers for this load, never fetch or retain signed URLs.
// Mixed traffic (e.g. preloading) is not evidence for a single episode.
function includeSegments(load: MediaLoad, entries: PerformanceEntry[]) {
  for (const entry of entries) {
    if (load.cid === null || load.inspected) return;
    if (
      // The player can start fetching before it attaches the MediaSource.
      entry.startTime + (entry.duration || 0) < load.start ||
      !/^https:\/\/(?:[\w-]+\.)*bilivideo\.(?:com|cn)\//iu.test(entry.name)
    )
      continue;
    const cid = contentId(entry.name);
    if (cid) load.cid = load.cid && load.cid !== cid ? null : cid;
  }
}

// Long courses can fill the page's resource timing buffer before P3.
// Listen only between loadstart and the first decoded frame, without
// increasing the page's buffer or changing any network requests.
export function observeBilibiliSegments(video: HTMLVideoElement) {
  const load = mediaLoad(video);
  const Observer = video.ownerDocument.defaultView?.PerformanceObserver;
  if (!load.src.startsWith('blob:') || !Observer?.supportedEntryTypes?.includes('resource')) return;
  const observer = new Observer((list) => includeSegments(load, list.getEntries()));
  observer.observe({ entryTypes: ['resource'] });
  return () => {
    includeSegments(load, observer.takeRecords());
    observer.disconnect();
  };
}

export type EpisodeEvidence = 'match' | 'conflict' | 'missing' | 'mixed' | 'unverified';

export function episodeEvidence(
  video: HTMLVideoElement,
  load: MediaLoad,
  part: number | undefined
): EpisodeEvidence {
  load.frameHref ??= video.ownerDocument.location.href;
  if (!load.inspected && !load.reused) {
    if (load.src.startsWith('blob:')) {
      // Also cover a session started after the media was already playing.
      includeSegments(
        load,
        video.ownerDocument.defaultView?.performance.getEntriesByType?.('resource') ?? []
      );
    } else {
      const id = contentId(load.src);
      if (id) load.cid = id;
    }
    load.inspected = true;
  }
  const selected = selectedBilibiliEpisode(video.ownerDocument);
  if (selected && selected.part !== part) return 'conflict';
  const row = selected && episodeAtPosition(selected);
  if (
    row?.conflict ||
    (row?.seconds !== undefined &&
      Number.isFinite(video.duration) &&
      Math.abs(video.duration - row.seconds) > 1)
  )
    return 'conflict';
  if (load.cid === null) return 'mixed';
  if (load.reused) return 'unverified';
  if (!selected) return 'missing';
  if (!row?.key || !load.cid) return 'unverified';
  if (load.cid !== row.key) return 'conflict';
  // The player sets MediaSource.duration and can preload any CID while
  // displaying a different part. Only a direct resource can establish a match.
  if (!row.aligned || load.src.startsWith('blob:') || load.stream) return 'unverified';
  return 'match';
}
