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

// Bind a decoded load, never a reusable player node. A load can be observed
// before the address changes. A second address without an intervening load
// leaves multiple possible owners and requires independent evidence.
export class BilibiliPlayback {
  private bound?: Binding;
  private target?: Target;
  private loading?: { load: MediaLoad; target: Target };
  private ambiguous = false;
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
      episodeEvidence(video, load, part) === false
    )
      return false;
    this.bind(candidate);
    return true;
  }

  private bind(binding: Binding) {
    this.bound = binding;
    this.waiting = false;
    this.ambiguous = false;
    this.candidate = undefined;
    delete this.loading;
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
    const last = this.target;
    const load = video ? mediaLoad(video) : undefined;
    if (
      last &&
      !sameTarget(last, next) &&
      this.waiting &&
      prior &&
      !sameTarget(last, prior) &&
      !this.loading
    )
      this.ambiguous = true;
    if (this.candidate?.part && this.candidate.load === load && !sameTarget(this.candidate, next))
      this.ambiguous = true;
    this.target = next;
    this.waiting = true;
    this.candidate = undefined;
    const continuous = prior && prior.video === video && prior.load === load;
    const discovery = continuous && prior.href === href && !prior.part && part;
    const changed = this.retirePrevious(next, Boolean(continuous));
    if (!video || !load) return changed;
    const moved = prior && !sameTarget(prior, next);
    if (!decoded(video)) {
      if (moved && !continuous && this.loading?.load !== load)
        this.loading = { load, target: next };
      return changed;
    }

    const binding = { ...next, video, load };
    if (prior && (prior.load.src || prior.load.stream) && !load.src && !load.stream) return changed;
    if (continuous && moved && !discovery && (load.src || load.stream)) return changed;

    // A positive content ID match can resolve overlapping navigation. A
    // mismatch vetoes even user confirmation until a matching frame arrives.
    const evidence = episodeEvidence(video, load, part);
    if (evidence === false) return changed;
    if (evidence === undefined && !discovery && (load.src || load.stream)) {
      if (this.loading?.load === load && !sameTarget(this.loading.target, next)) return changed;
      if (!prior && !initialRoute(load, next)) return changed;

      // A decoded replacement with no corresponding route is ambiguous.
      // A later, unrelated navigation cannot retroactively claim it.
      const replacement = prior && !continuous && !moved;
      const unmarkedReload = prior && !part && prior.video === video;
      if (!continuous && (this.ambiguous || (replacement && !unmarkedReload))) {
        this.candidate = binding;
        return changed;
      }
    }
    this.bind(binding);
    return discovery ? this.unresolved.release(discovery) : changed;
  }
}
