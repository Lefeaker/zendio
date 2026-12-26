import type { PlayerScope } from './bilibiliPlayerBridge';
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
  hadBuffer?: boolean;
  referenceCid?: string;
  sawOtherCid?: boolean;
  playerVerified?: boolean;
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
  if (load && load.src === video.currentSrc && load.stream === video.srcObject) {
    if (!load.src.startsWith('blob:') || !load.hadBuffer || video.buffered.length) return load;
    // A seek beyond the currently buffered ranges can temporarily remove
    // every range. Capture remains blocked until seeking ends and the player
    // is checked again. A drain before the seek still retires the binding.
    if (video.seeking && load.playerVerified && !load.sawOtherCid) return load;
    return replaceBufferedMedia(video, load);
  }
  const doc = video.ownerDocument;
  const initial = doc.defaultView?.performance.getEntriesByType?.('navigation')[0]?.name;
  return createLoad(video, initial ?? doc.location.href, 0);
}

function replaceBufferedMedia(video: HTMLVideoElement, previous: MediaLoad) {
  const next = createLoad(video, video.ownerDocument.location.href, previous.start);
  next.reused = true;
  return next;
}

// MediaSource can replace the buffered contents in place without loadstart.
// Wait for a frame event after a route or segment change to retire the previous
// verification (including an unconfirmed one). Reuse never proves ownership.
export function recordBilibiliFrame(video: HTMLVideoElement) {
  const previous = mediaLoad(video);
  if (!previous.src.startsWith('blob:') || !decoded(video)) return;
  const href = video.ownerDocument.location.href;
  const before = previous.frameHref;
  const changedRoute =
    before &&
    before !== href &&
    detectVideoIdentity(before).canonicalUrl !== detectVideoIdentity(href).canonicalUrl;
  if (!changedRoute && !previous.sawOtherCid) return;
  replaceBufferedMedia(video, previous);
}

export function decoded(video: HTMLVideoElement) {
  if (video.seeking || (video.src && video.src !== video.currentSrc)) return false;
  // readyState can still be HAVE_ENOUGH_DATA after SourceBuffer.remove().
  if (loads.get(video)?.reused && !video.buffered.length) return false;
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
    if (
      // The player can start fetching before it attaches the MediaSource.
      entry.startTime + (entry.duration || 0) < load.start ||
      !/^https:\/\/(?:[\w-]+\.)*bilivideo\.(?:com|cn)\//iu.test(entry.name)
    )
      continue;
    const cid = contentId(entry.name);
    if (!cid) continue;
    if (load.inspected || load.reused) {
      // A segment may be prefetched before the player drains and refills
      // between events. Only invalidate on the next seeked/canplay. A
      // request never authorizes a frame or changes the selected part.
      if (load.referenceCid && cid !== load.referenceCid) load.sawOtherCid = true;
    } else if (load.cid !== null) {
      load.cid = load.cid && load.cid !== cid ? null : cid;
    }
  }
}

// Resource timing may fill up before the next part. Only collect IDs until
// the first decoded frame. Later traffic may invalidate a binding but can
// never supply positive evidence about the decoded frame.
export function observeBilibiliSegments(video: HTMLVideoElement) {
  const Observer = video.ownerDocument.defaultView?.PerformanceObserver;
  if (!Observer?.supportedEntryTypes?.includes('resource')) return;
  const inspect = (entries: PerformanceEntry[]) => {
    if (!entries.some((entry) => contentId(entry.name))) return;
    const load = mediaLoad(video);
    if (load.src.startsWith('blob:')) includeSegments(load, entries);
  };
  const observer = new Observer((list) => inspect(list.getEntries()));
  observer.observe({ entryTypes: ['resource'] });
  return () => {
    inspect(observer.takeRecords());
    observer.disconnect();
  };
}

export type EpisodeEvidence =
  | 'presented'
  | 'match'
  | 'conflict'
  | 'missing'
  | 'mixed'
  | 'unverified';

export function episodeEvidence(
  video: HTMLVideoElement,
  load: MediaLoad,
  part: number | undefined
): EpisodeEvidence {
  if (load.src.startsWith('blob:') && video.buffered.length) load.hadBuffer = true;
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
  // A reused load can be observed before the selection catches up.
  // Compare later requests with the current row, never infer a match from it.
  if (load.src.startsWith('blob:')) load.referenceCid = row?.key || load.cid || load.referenceCid;
  if (load.src.startsWith('blob:')) {
    const doc = video.ownerDocument;
    const bridge = (doc.defaultView as PlayerScope | null)?.__zendioBiliFrame;
    const href = doc.location.href;
    const frame = bridge?.(video);
    const identity = frame?.identity;
    if (identity === 'conflict') return 'conflict';
    if (identity) {
      const current = detectVideoIdentity(href);
      if (
        current.videoId !== identity.bvid ||
        identity.part !== part ||
        (row?.key && row.key !== identity.cid) ||
        video.currentSrc !== load.src ||
        href !== doc.location.href ||
        !video.isConnected
      )
        return 'conflict';
      if (
        !load.reused &&
        row?.aligned &&
        frame?.presented &&
        load.cid !== null &&
        (!load.cid || load.cid === identity.cid)
      ) {
        load.playerVerified = true;
        return 'presented';
      }
    }
  }
  if (load.cid === null) return 'mixed';
  if (load.reused) return 'unverified';
  if (!selected) return 'missing';
  if (!row?.key || !load.cid) return 'unverified';
  if (load.cid !== row.key) return 'conflict';
  // Without a verified presentation, a segment request can be only a
  // preload. Keep the existing direct-resource path separate.
  if (!row.aligned || load.src.startsWith('blob:') || load.stream) return 'unverified';
  return 'match';
}
