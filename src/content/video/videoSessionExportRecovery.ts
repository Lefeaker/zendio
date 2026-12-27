import { withRequestDeadline } from '../../shared/utils/requestDeadline';
import { formatPanelTime } from './videoTimeMath';
import { belongsToPart, timestampPart } from './platforms/bilibiliParts';
import {
  showSessionExportNotice,
  clearSessionExportNotice
} from '../shared/panels/sessionPanelRecovery';
import { missingOriginal, pendingCanvasEncoding, pendingScreenshotWrite } from './screenshotIntent';
import { notebookFields } from '@content/shared/panels/notebookDocument';
import { snapshotVideoExportCaptures } from './videoSessionExporter';
import { sessionExportSnapshotId } from '../../shared/sessionDrafts/exportAttempt';
import { buildVideoSessionDraftPayload } from './sessionDrafts';
import { restoreVideoDraftCachedScreenshots } from './videoSessionDraftScreenshotCache';
import type { VideoCapture } from './types';
import { planVideoNotebook, sortForExport } from './videoNotebookBody';
import { DEFAULT_SESSION_MESSAGES } from './sessionMessages';
import type { VideoSessionOperationContext } from './videoSessionOperationContext';

type SnapshotContext = Pick<
  VideoSessionOperationContext,
  'state' | 'getExportDestinationMetadata'
> &
  Partial<Pick<VideoSessionOperationContext, 'messages'>>;

export function videoExportSnapshotId(context: SnapshotContext): string {
  const destination = context.getExportDestinationMetadata?.();
  const payload = buildVideoSessionDraftPayload(
    {
      retentionPolicy: { maxItemsPerPage: null },
      ...notebookFields(context.state),
      captures: context.state.captures,
      commentDrafts: context.state.commentDrafts,
      platform: context.state.platform,
      videoId: context.state.videoId,
      videoUrl: context.state.videoUrl,
      canonicalUrl: context.state.canonicalUrl,
      videoTitle: context.state.videoTitle,
      ...(destination ? { destination } : {})
    },
    true
  );
  const { state } = context;
  if (state.captures.some((c) => c.kind === 'timestamp' && c.screenshotRef)) {
    // Keep previously issued snapshot IDs valid. A dropped preview cache ref
    // must not invalidate a new export that never included those bytes.
    const previous = state.exportAttempt?.snapshotId;
    if (previous && previous === sessionExportSnapshotId(payload)) return previous;
    const requested = new Set(referencedScreenshots(context, state.captures).map((c) => c.id));
    for (const capture of payload.captures)
      if (capture.kind === 'timestamp' && !requested.has(capture.id)) delete capture.screenshotRef;
  }
  return sessionExportSnapshotId(payload);
}

function referencedScreenshots(context: SnapshotContext, captures: VideoCapture[]) {
  const { state } = context;
  return planVideoNotebook(
    sortForExport([...captures]),
    context.messages ?? DEFAULT_SESSION_MESSAGES,
    state.canonicalUrl || state.videoUrl,
    state.videoTitle,
    state
  ).requestedScreenshotCaptures;
}

export function needsOriginalScreenshot(context: SnapshotContext): boolean {
  const captures = context.state.captures;
  return (
    captures.some((c) => c.kind === 'timestamp' && c.screenshotRequested && missingOriginal(c)) &&
    referencedScreenshots(context, captures).some(missingOriginal)
  );
}

export function hasVideoExportSource(context: SnapshotContext): boolean {
  const { exportAttempt, frozenExportPayload, captures } = context.state;
  if (
    !frozenExportPayload &&
    exportAttempt &&
    captures.some((c) => c.kind === 'timestamp' && c.screenshotPreparationFailed)
  ) {
    const required = referencedScreenshots(context, captures);
    if (required.some((c) => c.screenshotPreparationFailed && !c.screenshot)) return false;
  }
  return Boolean(frozenExportPayload || exportAttempt?.rebuild === 'video-v1');
}

export function canContinueVideoExport(context: SnapshotContext): boolean {
  const { frozenExportPayload, exportAttempt } = context.state;
  return (
    hasVideoExportSource(context) &&
    (Boolean(frozenExportPayload) || exportAttempt?.snapshotId === videoExportSnapshotId(context))
  );
}

/** Reuse original cache refs; a new frame is never a replacement for the exported bytes. */
export async function prepareVideoRecoveryCaptures(
  context: SnapshotContext & {
    dependencies: Pick<VideoSessionOperationContext['dependencies'], 'screenshotCacheRepository'>;
  }
): Promise<VideoCapture[]> {
  const captures = snapshotVideoExportCaptures(context.state.captures);
  const requested = referencedScreenshots(context, captures);
  await restoreVideoDraftCachedScreenshots(
    requested.filter((capture) => !capture.screenshot),
    context.dependencies.screenshotCacheRepository
  );
  if (requested.some((capture) => !capture.screenshot) || !canContinueVideoExport(context))
    throw new Error('CLIP_EXPORT_SNAPSHOT_UNAVAILABLE');
  return captures;
}

export async function prepareVideoExportScreenshots(context: VideoSessionOperationContext) {
  const { state, doc } = context;
  const { captures, ending } = state;
  if (
    state.exportAttempt ||
    !captures.some(
      (c) =>
        c.kind === 'timestamp' &&
        c.screenshotRequested &&
        (!c.screenshot || pendingScreenshotWrite(c) !== undefined)
    )
  )
    return true;
  const required = referencedScreenshots(context, captures);
  const pending = required.filter(
    (row) => pendingCanvasEncoding(row) !== undefined || pendingScreenshotWrite(row) !== undefined
  );
  if (pending.length) {
    // Encoding completion publishes the image and starts its cache write.
    // Re-read the write after the encoder settles, before freezing the ID.
    await withRequestDeadline(15_000, {}, () =>
      Promise.allSettled(
        pending.map(async (row) => {
          const encoding = pendingCanvasEncoding(row);
          if (encoding) await encoding;
          await pendingScreenshotWrite(row);
        })
      )
    ).catch(() => undefined);
    if (
      state.captures !== captures ||
      state.ending !== ending ||
      state.disconnected ||
      state.exporting ||
      state.saving
    )
      return false;
    if (pending.some((row) => pendingScreenshotWrite(row) !== undefined)) {
      showSessionExportNotice(doc, 'video', 'saveFailureGeneric');
      return false;
    }
  }
  if (state.platform !== 'bilibili') return true;
  const missing = (pending.length ? referencedScreenshots(context, captures) : required).find(
    (row) =>
      !row.screenshot &&
      !missingOriginal(row) &&
      (state.currentPart || !belongsToPart(row) || pending.includes(row))
  );
  if (missing) {
    const label = 'P' + (timestampPart(missing) ?? '?') + ' ' + formatPanelTime(missing.timeSec);
    showSessionExportNotice(doc, 'video', {
      key: 'videoPartMissingFrame',
      detail: label,
      captureId: missing.id
    });
    return false;
  }
  return true;
}

export function showMissingScreenshot(context: VideoSessionOperationContext): boolean {
  if (context.state.exportAttempt || !needsOriginalScreenshot(context)) return false;
  showSessionExportNotice(context.doc, 'video', screenshotRecoveryNotice(context));
  return true;
}
export function clearMissingScreenshotNotice(context: VideoSessionOperationContext) {
  if (!context.state.exportAttempt && !showMissingScreenshot(context))
    clearSessionExportNotice(context.doc, 'video');
}

export function screenshotRecoveryNotice(context: VideoSessionOperationContext) {
  return context.dependencies.screenshotCacheRepository?.requiresReload
    ? 'videoCacheReloadRequired'
    : 'videoOriginalScreenshotUnavailable';
}

export function showVideoExportRecovery(context: VideoSessionOperationContext): void {
  showSessionExportNotice(
    context.doc,
    'video',
    'saveResultUnknown',
    context.resumeExport,
    context.state.exportAttempt,
    canContinueVideoExport(context)
  );
}
