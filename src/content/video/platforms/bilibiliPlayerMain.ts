import { QUERY_PLAYER, PLAYER_REPLY } from './bilibiliPlayerBridge';

// Treat every value returned by the page as untrusted until checked below.
type PlayerValue = unknown;
type PlayerFields<K extends string> = Partial<Record<K, PlayerValue>>;
interface SiteWindow extends Window {
  player?: {
    mediaElement?(): PlayerValue;
    getManifest?(): PlayerFields<'bvid' | 'cid' | 'p'>;
    getMediaInfo?(): PlayerFields<'playUrl'>;
  };
  __INITIAL_STATE__?: {
    videoData?: PlayerFields<'bvid'> & { pages?: PlayerFields<'cid' | 'page'>[] };
  };
}

function numericId(value: PlayerValue) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && /^[1-9]\d{5,15}$/u.test(value) ? value : undefined;
}

function readPlayer(video: HTMLVideoElement) {
  const site: SiteWindow = window;
  const player = site.player;
  const data = site.__INITIAL_STATE__?.videoData;
  const pages = data?.pages;
  if (!Array.isArray(pages) || pages.length < 2 || pages.length > 9999 || !player?.mediaElement)
    return;
  if (player.mediaElement() !== video) return 'conflict';
  const manifest = player.getManifest?.();
  const bv = manifest?.bvid;
  const cid = numericId(manifest?.cid);
  const part = manifest?.p;
  if (
    !cid ||
    typeof bv !== 'string' ||
    !/^BV[a-zA-Z0-9]{8,62}$/u.test(bv) ||
    typeof part !== 'number' ||
    !Number.isInteger(part) ||
    part < 1 ||
    part > pages.length
  )
    return;
  if (data?.bvid !== bv) return 'conflict';
  let found = false;
  for (const row of pages) {
    if (numericId(row?.cid) !== cid && row?.page !== part) continue;
    if (found || row.page !== part || numericId(row.cid) !== cid) return 'conflict';
    found = true;
  }
  if (!found) return 'conflict';
  // A placeholder at loadstart names no media. The frame callback and
  // subsequent capture both require an actual matching CDN address.
  const raw = player.getMediaInfo?.()?.playUrl;
  let media = false;
  if (typeof raw === 'string' && raw.startsWith('https://') && raw.length <= 65536) {
    const primary = new URL(raw);
    if (
      primary.protocol !== 'https:' ||
      !/(^|\.)bilivideo\.(com|cn)$/u.test(primary.hostname) ||
      !primary.pathname.includes('/' + cid + '-')
    )
      return 'conflict';
    for (const match of raw.matchAll(/\/(\d{6,16})-\d+-\d+\.m4s(?=[?#"\s]|$)/gu)) {
      if (match[1] !== cid) return 'conflict';
      media = true;
    }
  }
  return bv + ':' + part + ':' + cid + ':' + (media ? '1' : '0');
}

window.addEventListener(
  QUERY_PLAYER,
  (event) => {
    const video = event.target;
    if (
      !(video instanceof HTMLVideoElement) ||
      !video.isConnected ||
      window.top !== window ||
      !/^\/video\/BV[a-zA-Z0-9]{8,62}\/?$/u.test(location.pathname)
    )
      return;
    try {
      const detail = readPlayer(video);
      video.dispatchEvent(new CustomEvent(PLAYER_REPLY, { detail: detail ?? '' }));
    } catch {
      // Always answer synchronously, even on failure, so an extra reply
      // cannot turn an absent player into positive evidence.
      video.dispatchEvent(new CustomEvent(PLAYER_REPLY, { detail: '' }));
    }
  },
  true
);
