import { isObjectRecord } from '../../shared/guards/object';
import { normalizeVideoScreenshotCacheRef } from '../../shared/videoScreenshotCache/types';
import { isRestorableSessionDraftStatus } from '../../shared/sessionDrafts';
import type { SessionDraftMutationQueue } from './sessionDraftMutationQueue';
import type { SessionDraftStoreStorage } from './sessionDraftStoreStorage';
export function createScreenshotReferenceGuard(
  queue: SessionDraftMutationQueue,
  storage: SessionDraftStoreStorage
) {
  // Hold the draft mutation queue through the cache transaction. A
  // release, claim or terminal removal must not race this liveness check.
  return <T>(run: (keys: ReadonlySet<string>) => Promise<T>) =>
    queue.run(async () => {
      const loaded = await storage.load();
      if (!loaded.ok) throw new Error(loaded.code);
      const keys = new Set<string>();
      for (const { record } of loaded.snapshot.records) {
        if (record.mode !== 'video' || !isRestorableSessionDraftStatus(record.status)) continue;
        const captures = record.payload.captures;
        if (!Array.isArray(captures)) continue;
        for (const item of captures) {
          if (!isObjectRecord(item)) continue;
          const ref = normalizeVideoScreenshotCacheRef(item.screenshotRef);
          if (ref) keys.add(ref.key);
        }
      }
      return run(keys);
    });
}
