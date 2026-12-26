import {
  FRAME_AVAILABLE,
  PLAYER_REPLY,
  QUERY_PLAYER,
  parsePlayerReading,
  type PlayerIdentity,
  type PlayerReading,
  type PlayerScope
} from './bilibiliPlayerBridge';

function query(video: HTMLVideoElement): PlayerReading {
  let reply: PlayerReading;
  let count = 0;
  function receive(event: Event) {
    if (event.target !== video || !(event instanceof CustomEvent)) return;
    count++;
    reply = parsePlayerReading(event.detail);
  }
  video.addEventListener(PLAYER_REPLY, receive);
  try {
    video.dispatchEvent(new Event(QUERY_PLAYER));
    return count === 1 ? reply : undefined;
  } finally {
    video.removeEventListener(PLAYER_REPLY, receive);
  }
}

interface FrameLoad {
  source: string;
  target: PlayerIdentity;
  presented: boolean;
  callback?: number;
}

const loads = new WeakMap<HTMLVideoElement, FrameLoad>();
const seen = new Set<string>();
function sameTarget(target: PlayerIdentity, identity: PlayerReading) {
  return (
    identity &&
    identity !== 'conflict' &&
    identity.bvid === target.bvid &&
    identity.part === target.part &&
    identity.cid === target.cid
  );
}

function invalidate(video: HTMLVideoElement) {
  const load = loads.get(video);
  loads.delete(video);
  if (load?.callback !== undefined) video.cancelVideoFrameCallback(load.callback);
}

// Observe a fresh load from document_start, before the user pauses or opens
// the notes panel. A seek alone cannot promote a different part on this URL.
function onMedia(event: Event) {
  const video = event.target;
  if (
    !event.isTrusted ||
    !(video instanceof HTMLVideoElement) ||
    video.hasAttribute('data-aiob-frame-copy')
  )
    return;
  if (event.type === 'emptied' || event.type === 'loadstart') invalidate(video);
  const source = video.currentSrc;
  if (
    !source.startsWith('blob:https://www.bilibili.com/') ||
    typeof video.requestVideoFrameCallback !== 'function' ||
    typeof video.cancelVideoFrameCallback !== 'function'
  )
    return;
  if (event.type === 'loadstart') {
    // Bound the per-document history. A repeated Blob URL is not a fresh
    // source, even if the site detaches it or mounts another video node.
    if (seen.has(source) || seen.size >= 10000 || source.length > 256) return;
    seen.add(source);
    const target = query(video);
    if (!target || target === 'conflict' || source !== video.currentSrc) return;
    loads.set(video, { source, target, presented: false });
  }
  const load = loads.get(video);
  if (!load || load.source !== source || load.presented || load.callback !== undefined) return;
  load.callback = video.requestVideoFrameCallback((_, frame) => {
    delete load.callback;
    if (
      loads.get(video) !== load ||
      !video.isConnected ||
      source !== video.currentSrc ||
      !Number.isFinite(frame.mediaTime) ||
      Math.abs(frame.mediaTime - video.currentTime) > 1
    )
      return;
    const identity = query(video);
    if (
      !identity ||
      identity === 'conflict' ||
      !identity.media ||
      !sameTarget(load.target, identity) ||
      video.currentSrc !== source ||
      loads.get(video) !== load ||
      !video.isConnected
    )
      return;
    load.presented = true;
    video.dispatchEvent(new Event(FRAME_AVAILABLE));
  });
}

for (const name of ['loadstart', 'emptied', 'loadeddata', 'playing', 'seeking', 'seeked'])
  document.addEventListener(name, onMedia, true);

(window as PlayerScope).__zendioBiliFrame = (video) => {
  const load = loads.get(video);
  const before = video.currentTime;
  const identity = query(video);
  if (load && identity && !sameTarget(load.target, identity)) invalidate(video);
  const presented = Boolean(
    load &&
    loads.get(video) === load &&
    load.presented &&
    video.currentSrc === load.source &&
    video.readyState >= 2 &&
    !video.seeking &&
    video.isConnected &&
    Math.abs(video.currentTime - before) < 0.25 &&
    identity &&
    identity !== 'conflict' &&
    identity.media
  );
  return { identity, presented };
};
