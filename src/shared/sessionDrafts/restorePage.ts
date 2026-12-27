import { matchesSessionDraftPageIdentity, type SessionDraftPageReference } from './pageIdentity';
import { parseLegacyVideoCaptureIdentity } from './legacyVideoCaptureKey';

// Recovery may follow another part of the same video. Writes, lease ownership
// and storage keys still use the exact URL of the record that was claimed.
export function sessionDraftRestoreMatch(
  left: SessionDraftPageReference,
  right: SessionDraftPageReference
): 'exact' | 'same-video' | undefined {
  if (matchesSessionDraftPageIdentity(left, right)) return 'exact';
  if (left.mode !== 'video' || right.mode !== 'video') return;
  const video = parseLegacyVideoCaptureIdentity(left.pageUrl);
  if (
    video?.platform === 'bilibili' &&
    parseLegacyVideoCaptureIdentity(right.pageUrl)?.storageKey === video.storageKey &&
    new URL(left.pageUrl).origin === new URL(right.pageUrl).origin
  )
    return 'same-video';
}

export function matchesSessionDraftRestorePage(
  left: SessionDraftPageReference,
  right: SessionDraftPageReference
) {
  return sessionDraftRestoreMatch(left, right) !== undefined;
}
