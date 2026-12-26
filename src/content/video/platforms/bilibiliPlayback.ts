import { UnmarkedTimestamps } from './bilibiliParts';
import { decoded, episodeEvidence, mediaLoad, type MediaLoad } from './bilibiliMedia';
import { detectVideoIdentity } from '../utils';
import type { VideoTimestampCapture } from '../types';

interface Target {
  key: string;
  href: string;
  part: number | undefined;
}
type Binding = Target & { video: HTMLVideoElement; load: MediaLoad };

function sameTarget(a: Target, b: Target) {
  return a.key === b.key && (a.part ?? 1) === (b.part ?? 1);
}

function initialRoute(load: MediaLoad, target: Target) {
  if (load.href === target.href) return true;
  const origin = detectVideoIdentity(load.href);
  if (origin.platform !== 'bilibili') return true;
  return (
    origin.storageKey === target.key &&
    (Number(new URL(load.href).searchParams.get('p')) || 1) === (target.part ?? 1)
  );
}

// Readiness, resource identity and episode ownership are separate facts.
// The only reusable authorization is for this exact load on this target.
export class BilibiliPlayback {
  private bound?: Binding & { provisional: boolean };
  private waiting = false;
  private readonly unresolved = new UnmarkedTimestamps();
  private candidate: Binding | undefined;

  get switching() {
    return this.waiting;
  }
  get confirmation() {
    return this.candidate;
  }

  remember(capture: VideoTimestampCapture) {
    if (this.bound && !this.bound.part) this.unresolved.remember(capture);
  }

  accepts(video: HTMLVideoElement | null): video is HTMLVideoElement {
    return Boolean(
      video &&
      !this.waiting &&
      this.bound?.video === video &&
      this.bound.load === mediaLoad(video) &&
      decoded(video)
    );
  }

  confirm(candidate: Binding) {
    const { video, load, href, part } = candidate;
    if (
      this.candidate?.load !== load ||
      this.candidate.href !== href ||
      this.candidate.part !== part ||
      !video.isConnected ||
      video.ownerDocument.location.href !== href ||
      mediaLoad(video) !== load ||
      !decoded(video) ||
      episodeEvidence(video, load, part) === 'conflict'
    )
      return false;
    this.bind(candidate);
    return true;
  }

  private bind(binding: Binding, provisional = false) {
    binding.load.frameHref = binding.href;
    this.bound = { ...binding, provisional };
    this.waiting = false;
    this.candidate = undefined;
  }

  private retirePrevious(next: Target, continuous: boolean) {
    const prior = this.bound;
    if (!prior || (continuous && prior.href === next.href)) return false;
    // p=1 is not enough to display a group, but remains valid historical
    // evidence if the same BV later turns out to have more than one part.
    const first =
      prior.key === next.key && !prior.part && new URL(prior.href).searchParams.get('p') === '1';
    if (first && prior.href === next.href && !next.part) {
      this.unresolved.detach();
      return false;
    }
    return this.unresolved.release(first && next.part ? 1 : undefined);
  }

  observe(
    key: string,
    href: string,
    part: number | undefined,
    video: HTMLVideoElement | null
  ): boolean {
    const next = { key, href, part };
    const prior = this.bound;
    const load = video ? mediaLoad(video) : undefined;
    this.waiting = true;
    this.candidate = undefined;
    const continuous = prior && prior.video === video && prior.load === load;
    const discovery = continuous && prior.href === href && !prior.part && part;
    const changed = this.retirePrevious(next, Boolean(continuous));
    if (!video || !load || !decoded(video)) return changed;
    const binding = { ...next, video, load };
    const native = Boolean(load.src || load.stream);
    const previousMedia = prior && (prior.load.src || prior.load.stream);
    if (previousMedia && !native) return changed;
    // An address change cannot reassign the already bound frame.
    if (native && continuous && !sameTarget(prior, next) && !discovery) return changed;

    const evidence = episodeEvidence(video, load, part);
    if (evidence === 'conflict') return changed;
    // Single-video bootstrap is provisional. Explicit part URLs, a restored
    // multipart draft or a late list all withdraw this permission. Only a
    // direct match or the user's confirmation survives repeated observations.
    const verified = continuous && !prior.provisional && sameTarget(prior, next);
    const provisional = native && !verified && evidence !== 'match';
    if (provisional) {
      const single =
        !part &&
        evidence === 'missing' &&
        (continuous ? prior.provisional : !previousMedia && initialRoute(load, next));
      if (!single) {
        this.candidate = binding;
        return changed;
      }
    }
    this.bind(binding, provisional);
    return part && continuous ? this.unresolved.release(part) || changed : changed;
  }
}
