import {
  installPlayerReader,
  inspectSource,
  retireLoad,
  observeMediaEvent,
  mediaLoad,
  BILIBILI_MEDIA_EVENTS,
  observeBilibiliMedia,
  decoded
} from './bilibiliMedia';
import {
  FRAME_AVAILABLE,
  PLAYER_REPLY,
  QUERY_PLAYER,
  parsePlayerReading,
  type PlayerIdentity,
  type PlayerReading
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

const observers = new WeakMap<HTMLVideoElement, () => void>();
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

function observeLoad(video: HTMLVideoElement) {
  const observer = observeBilibiliMedia(video, onMedia);
  observers.set(video, observer.stop);
  return observer.trackingSegments;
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
  // Observe both the positive and the invalidating signals for the whole
  // load, even when the user has never opened the notebook.
  if (event.type === 'emptied' || event.type === 'loadstart') {
    observers.get(video)?.();
    observers.delete(video);
    if (event.type === 'emptied') {
      retireLoad(video);
      return;
    }
  }
  observeMediaEvent(video, event);
  if (event.type === 'progress') return;
  const source = video.currentSrc;
  if (event.type === 'loadstart') {
    const trackingSegments = observeLoad(video);
    if (
      !trackingSegments ||
      !source.startsWith('blob:https://www.bilibili.com/') ||
      typeof video.requestVideoFrameCallback !== 'function' ||
      typeof video.cancelVideoFrameCallback !== 'function' ||
      seen.has(source) ||
      seen.size >= 10000 ||
      source.length > 256
    )
      return;
    seen.add(source);
    const target = query(video);
    if (!target || target === 'conflict' || source !== video.currentSrc) return;
    const load = mediaLoad(video);
    load.referenceCid = target.cid;
    load.player = { target, presented: false };
  }
  const load = mediaLoad(video);
  const player = load.player;
  if (!player || player.presented) return;
  // A pending first frame belongs to the position before a seek. It must
  // neither block the new request nor clear it if its callback arrives late.
  if (player.callback !== undefined) {
    if (event.type !== 'seeking' || player.seekTime === video.currentTime) return;
    video.cancelVideoFrameCallback(player.callback);
  }
  const requestFrame = (seekTime?: number) => {
    const request = video.requestVideoFrameCallback((_, frame) => {
      if (player.callback !== request) return;
      delete player.callback;
      delete player.seekTime;
      if (
        mediaLoad(video) !== load ||
        load.player !== player ||
        !video.isConnected ||
        source !== video.currentSrc ||
        !Number.isFinite(frame.mediaTime)
      )
        return;
      if (Math.abs(frame.mediaTime - video.currentTime) > 1) {
        // A page can seek between two callbacks for the same presented frame.
        // The paused target may be submitted before seeking is dispatched.
        // Re-arm once for that position, never accept the old frame.
        if (seekTime === undefined && video.seeking && !load.seekPending)
          requestFrame(video.currentTime);
        return;
      }
      const identity = query(video);
      if (
        !identity ||
        identity === 'conflict' ||
        !identity.media ||
        !sameTarget(player.target, identity) ||
        video.currentSrc !== source ||
        mediaLoad(video) !== load ||
        load.player !== player ||
        !video.isConnected
      )
        return;
      inspectSource(video, load);
      load.hadBuffer = video.buffered.length > 0;
      player.presented = true;
      video.dispatchEvent(new Event(FRAME_AVAILABLE));
    });
    player.callback = request;
    if (seekTime === undefined) delete player.seekTime;
    else player.seekTime = seekTime;
  };
  requestFrame();
}

for (const name of BILIBILI_MEDIA_EVENTS) document.addEventListener(name, onMedia, true);

function read(video: HTMLVideoElement) {
  // The load may have started off-document. Observe future changes but
  // never grant a first-frame credential retroactively.
  if (!observers.has(video)) observeLoad(video);
  const load = mediaLoad(video);
  const before = video.currentTime;
  const identity = query(video);
  if (load.player && identity && !sameTarget(load.player.target, identity)) delete load.player;
  const presented = Boolean(
    load.player?.presented &&
    mediaLoad(video) === load &&
    video.currentSrc === load.src &&
    decoded(video) &&
    video.isConnected &&
    Math.abs(video.currentTime - before) < 0.25 &&
    identity &&
    identity !== 'conflict' &&
    identity.media
  );
  return { identity, presented };
}

installPlayerReader(read);
