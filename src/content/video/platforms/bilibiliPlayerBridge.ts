// Only a synchronous identity query crosses worlds. Never send a media
// URL, notebook contents, a callback or a privileged extension command.
export const QUERY_PLAYER = 'zendio:bili-query';
export const PLAYER_REPLY = 'zendio:bili-identity';
export const FRAME_AVAILABLE = 'zendio:bili-frame';

export interface PlayerIdentity {
  bvid: string;
  part: number;
  cid: string;
  media: boolean;
}

export type PlayerReading = PlayerIdentity | 'conflict' | undefined;

export function parsePlayerReading(value: unknown): PlayerReading {
  if (value === 'conflict') return value;
  if (typeof value !== 'string' || value.length > 100) return;
  const fields = /^(BV[a-zA-Z0-9]{8,62}):([1-9]\d{0,3}):([1-9]\d{5,15}):([01])$/u.exec(value);
  if (!fields) return;
  return { bvid: fields[1], part: Number(fields[2]), cid: fields[3], media: fields[4] === '1' };
}

export interface PlayerFrame {
  identity: PlayerReading;
  presented: boolean;
}

// This getter exists only in the extension's isolated world. On other
// browsers and documents the existing manual verification remains available.
export type PlayerScope = Window & {
  __zendioBiliFrame?: (video: HTMLVideoElement) => PlayerFrame;
};
