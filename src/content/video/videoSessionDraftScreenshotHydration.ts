import { withRequestDeadline } from '../../shared/utils/requestDeadline';
import type { VideoSessionState } from './sessionState';
import type { VideoCapture } from './types';
import type { VideoSessionDraftControllerOptions } from './videoSessionRuntimePorts';
import { restoreVideoDraftCachedScreenshots } from './videoSessionDraftScreenshotCache';

export interface RestoredVideoDraftScreenshotHydrationSettledResult {
  isCurrent: boolean;
  hydratedCount: number;
  invalidRefCount: number;
  staleRefCount: number;
  failedCount: number;
}

interface RestoredVideoDraftScreenshotHydrationArgs {
  captures: VideoCapture[];
  preserveRefs?: boolean;
  screenshotCache: VideoSessionDraftControllerOptions['screenshotCache'];
  isCurrent: () => boolean;
  onScreenshotHydrationStart?: (() => void) | undefined;
  onScreenshotHydrationChange?: (() => void) | undefined;
  onScreenshotHydrationSettled?:
    | ((result: RestoredVideoDraftScreenshotHydrationSettledResult) => void)
    | undefined;
  scheduleSave: () => Promise<void>;
}

// Only Finish needs to join the cache read. Rendering and Cancel stay independent.
const pending = new WeakMap<VideoCapture[], Promise<boolean>>();
const RESTORE_WAIT_MS = 15_000;

export async function waitForRestoredFrames(state: VideoSessionState): Promise<boolean> {
  const captures = state.captures;
  const read = pending.get(captures);
  if (
    !read ||
    !captures.some(
      (c) => c.kind === 'timestamp' && c.screenshotRequested && c.screenshotRef && !c.screenshot
    )
  )
    return true;
  const current = await withRequestDeadline(RESTORE_WAIT_MS, {}, () => read);
  return current && state.captures === captures && !state.disconnected;
}

export function scheduleRestoredVideoDraftScreenshotHydration(
  args: RestoredVideoDraftScreenshotHydrationArgs
): void {
  args.onScreenshotHydrationStart?.();
  const read = hydrateRestoredScreenshots(args);
  pending.set(args.captures, read);
  const clear = () => {
    if (pending.get(args.captures) === read) pending.delete(args.captures);
  };
  void read.then(clear, clear);
}

async function hydrateRestoredScreenshots({
  captures,
  screenshotCache,
  preserveRefs = false,
  isCurrent,
  onScreenshotHydrationStart: _onScreenshotHydrationStart,
  onScreenshotHydrationChange,
  onScreenshotHydrationSettled,
  scheduleSave
}: RestoredVideoDraftScreenshotHydrationArgs): Promise<boolean> {
  let isHydrationCurrent = false;
  let settledResult: Omit<RestoredVideoDraftScreenshotHydrationSettledResult, 'isCurrent'> = {
    hydratedCount: 0,
    invalidRefCount: 0,
    staleRefCount: 0,
    failedCount: 0
  };
  try {
    const result = await restoreVideoDraftCachedScreenshots(captures, screenshotCache, {
      preserveRefs
    });
    settledResult = result;
    isHydrationCurrent = isCurrent();
    if (!isHydrationCurrent) {
      return false;
    }

    const removedRefCount = result.invalidRefCount + result.staleRefCount;
    if (result.hydratedCount > 0 || removedRefCount > 0) {
      onScreenshotHydrationChange?.();
    }
    if (!preserveRefs && removedRefCount > 0) {
      void scheduleSave().catch((error) => {
        console.warn(
          '[VideoSession] Failed to save draft after clearing stale screenshot refs:',
          error
        );
      });
    }
    return true;
  } finally {
    onScreenshotHydrationSettled?.({
      isCurrent: isHydrationCurrent,
      ...settledResult
    });
  }
}
