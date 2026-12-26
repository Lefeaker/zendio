import type { VideoTimestampCapture } from '../types';

type Media = { video: HTMLVideoElement; src: string; stream: HTMLVideoElement['srcObject'] };
type Binding = Media & { key: string; href: string; part: number | undefined };

function decoded(video: HTMLVideoElement) {
  // A declared source may point at a new resource while currentSrc still
  // exposes the old decoded frame. Source-less players have no such signal.
  if (video.src && video.src !== video.currentSrc) return false;
  return (
    video.readyState >= 2 || !(video.currentSrc || video.srcObject || video.querySelector('source'))
  );
}

function sameMedia(media: Media, video: HTMLVideoElement) {
  return (
    media.video === video && media.src === video.currentSrc && media.stream === video.srcObject
  );
}

// URL changes and media loads arrive in either order. Keep the last matched
// pair until the second half arrives. No timer can establish frame ownership.
export class BilibiliPlayback {
  private bound?: Binding;
  private loading?: { video: HTMLVideoElement; src: string; part: number | undefined };
  private readonly unresolved = new Set<VideoTimestampCapture>();
  private waiting = false;

  get switching() {
    return this.waiting;
  }

  remember(capture: VideoTimestampCapture) {
    if (this.bound && !this.bound.part) this.unresolved.add(capture);
  }

  accepts(video: HTMLVideoElement | null): video is HTMLVideoElement {
    return Boolean(
      video && !this.waiting && this.bound && sameMedia(this.bound, video) && decoded(video)
    );
  }

  observe(
    key: string,
    href: string,
    part: number | undefined,
    video: HTMLVideoElement | null
  ): boolean {
    const previous = this.bound;
    const samePage = previous?.key === key && previous.href === href;
    const sameSource = Boolean(previous && video && sameMedia(previous, video));
    // An explicit p=1 only becomes evidence of multipart content once a
    // second part appears. Never infer this for an unmarked historical link.
    const firstKnown =
      previous &&
      previous.key === key &&
      !previous.part &&
      part &&
      part > 1 &&
      new URL(previous.href).searchParams.get('p') === '1';
    const resolvedFirst = firstKnown ? this.resolve(1) : false;
    if (!samePage || !sameSource) this.unresolved.clear();
    this.waiting = true;
    if (!video) return resolvedFirst;
    const src = video.currentSrc;
    const stream = video.srcObject;
    const native = Boolean(src || stream);
    const moved = Boolean(
      previous && (previous.key !== key || (previous.part ?? 1) !== (part ?? 1))
    );
    const discovery = samePage && !previous?.part && sameSource && Boolean(part);
    if (!decoded(video)) {
      // A later navigation can supersede this load before it decodes.
      const loadingSrc = video.src || src;
      if (this.loading?.video !== video || this.loading.src !== loadingSrc)
        this.loading = { video, src: loadingSrc, part: moved ? part : undefined };
      return resolvedFirst;
    }
    if (
      this.loading?.video === video &&
      this.loading.src === src &&
      this.loading.part !== undefined &&
      this.loading.part !== part
    )
      return resolvedFirst;
    if (previous && (previous.src || previous.stream) && !discovery) {
      const mediaChanged = previous.src !== src || previous.stream !== stream;
      if (!native || moved !== mediaChanged) return resolvedFirst;
    }
    this.waiting = false;
    delete this.loading;
    this.bound = { video, src, stream, key, href, part };
    return resolvedFirst || Boolean(discovery && part && this.resolve(part));
  }

  private resolve(part: number) {
    if (!this.unresolved.size) return false;
    // Backfill only records made on this exact continuous media instance.
    for (const capture of this.unresolved) {
      const target = new URL(capture.url);
      target.searchParams.set('p', String(part));
      capture.url = target.href;
    }
    this.unresolved.clear();
    return true;
  }
}
