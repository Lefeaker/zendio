import { isPageExit } from '../runtime/contentSessionRegistry';
import { requestId } from '../sessionDrafts/sessionDraftRequestIdentity';
import { matchesSessionDraftRecordPageIdentity } from '@shared/sessionDrafts/pageIdentity';
import { unpackLargeComments } from '@shared/sessionDrafts/largeComments';
import { notebookPayloadSchema } from '@shared/sessionDrafts/notebook';
import { restoreNotebook } from '@content/shared/panels/notebookStorage';
import { readSessionExportAttempt } from '../../shared/sessionDrafts/exportAttempt';
import { z } from 'zod';
import {
  parseExportDestinationMetadata,
  type ExportDestinationMetadata
} from '@shared/exportDestination';
import {
  createSessionDraftStorageKey,
  type ReaderSessionDraftEnvelope,
  type ReaderSessionDraftHighlightPayload,
  type ReaderSessionDraftPayload,
  SessionDraftEnvelopeSchema,
  type SessionCommentDraftSnapshot,
  type SessionDraftSelectAndClaimResult
} from '@shared/sessionDrafts';
import type { SessionDraftMessageRepository } from '../sessionDrafts/sessionDraftRepository';
import type { ReaderHighlightManager, ReaderHighlightRecord } from './services/highlightManager';
import { createDetachedReaderHighlight } from './sessionOperationSelection';
import { resolveHighlightRanges } from './sessionDraftTextResolver';
import {
  ReaderDraftHighlightSchema,
  buildReaderSessionDraftEnvelope,
  countStoredReaderDraftHighlights,
  createReaderSessionDraftId
} from './sessionDraftPayload';

export { buildReaderSessionDraftEnvelope, createReaderSessionDraftId };

export function bindReaderSessionDraftLifecycle(
  doc: Document,
  flushForRestore: () => Promise<void>,
  flushActive?: () => Promise<void>
): () => void {
  let flushing: Promise<void> | undefined;
  const flush = (event: PageTransitionEvent) => {
    if (!isPageExit(event)) {
      void flushActive?.().catch((error) =>
        console.warn('[ReaderSession] Cached draft save failed', error)
      );
      return;
    }
    flushing ??= flushForRestore().finally(() => {
      flushing = undefined;
    });
  };
  doc.defaultView?.addEventListener('pagehide', flush, { capture: true, passive: true });
  return () => doc.defaultView?.removeEventListener('pagehide', flush, true);
}

export async function discardReaderSessionDraftCandidate(
  repository: Pick<SessionDraftMessageRepository, 'remove'>,
  storageKey: string
): Promise<void> {
  try {
    await repository.remove({ key: storageKey });
  } catch (error) {
    console.warn('[ReaderSession] Failed to discard invalid stored session draft:', error);
  }
}

const ReaderDraftPayloadSchema = notebookPayloadSchema.extend({
  exportAttempt: z.unknown().optional(),
  mode: z.literal('reader'),
  url: z.string().url(),
  title: z.string(),
  destination: z
    .object({
      kind: z.enum(['vault', 'downloads', 'primary-vault']),
      previewKey: z.string().optional().catch(undefined),
      vaultId: z.string().optional()
    })
    .optional(),
  highlights: z.array(ReaderDraftHighlightSchema),
  commentDrafts: z.record(z.string(), z.string())
});

export interface ReaderSessionDraftPayloadV1 extends ReaderSessionDraftPayload {
  mode: 'reader';
  url: string;
  title: string;
  destination?: ExportDestinationMetadata;
  highlights: ReaderSessionDraftHighlightPayload[];
  commentDrafts: SessionCommentDraftSnapshot;
}

export interface LoadedReaderSessionDraft {
  envelope: ReaderSessionDraftEnvelope;
  storageKey: string;
  payload: ReaderSessionDraftPayloadV1;
}

export type ReaderSessionDraftLoadCleanup = 'not_needed' | 'removed' | 'remove_failed';

export type LoadedReaderSessionDraftResult =
  | {
      status: 'none';
      highlightCount: number;
      cleanup: ReaderSessionDraftLoadCleanup;
    }
  | {
      status: 'loaded';
      highlightCount: number;
      cleanup: ReaderSessionDraftLoadCleanup;
      draft: LoadedReaderSessionDraft;
    }
  | {
      status: 'invalid_removed';
      highlightCount: number;
      cleanup: ReaderSessionDraftLoadCleanup;
      storageKey: string;
    };

export interface RestoredReaderHighlights {
  highlights: ReaderHighlightRecord[];
  detachedHighlightIds: string[];
}

export async function loadLatestReaderSessionDraft(
  repository: Pick<SessionDraftMessageRepository, 'selectAndClaim' | 'remove'>,
  pageUrl: string
): Promise<LoadedReaderSessionDraft | null> {
  const result = await loadReaderDraftCandidate(repository, pageUrl);
  return result.kind === 'loaded' ? result.draft : null;
}

async function loadReaderDraftCandidate(
  repository: Pick<SessionDraftMessageRepository, 'selectAndClaim' | 'remove'> &
    Partial<Pick<SessionDraftMessageRepository, 'adoptClaimed'>>,
  pageUrl: string,
  initialClaimedDraft?: ReaderSessionDraftEnvelope
): Promise<
  | { kind: 'none' }
  | {
      kind: 'invalid';
      storageKey: string;
      highlightCount: number;
      cleanup: ReaderSessionDraftLoadCleanup;
    }
  | { kind: 'loaded'; draft: LoadedReaderSessionDraft }
> {
  const parsedInitial = initialClaimedDraft
    ? SessionDraftEnvelopeSchema.safeParse(initialClaimedDraft)
    : null;
  if (parsedInitial && !parsedInitial.success) {
    throw new Error('SESSION_DRAFT_REVISION_INVALID');
  }
  if (parsedInitial?.success) {
    if (!matchesSessionDraftRecordPageIdentity(parsedInitial.data, { mode: 'reader', pageUrl }))
      return { kind: 'none' };
    repository.adoptClaimed?.(parsedInitial.data);
  }
  const selected: SessionDraftSelectAndClaimResult = initialClaimedDraft
    ? {
        outcome: 'claimed',
        revision: parsedInitial?.success ? parsedInitial.data.revision : 0,
        envelope: parsedInitial?.success ? parsedInitial.data : undefined,
        selectionReason: 'restorable',
        invalidRemovedCount: 0
      }
    : await repository.selectAndClaim({
        operation: 'selectAndClaim',
        requestId: requestId('reader-claim'),
        mode: 'reader',
        pageUrl
      });
  if (selected.outcome === 'conflict' && selected.code === 'OWNER_ACTIVE') return { kind: 'none' };
  if (selected.outcome === 'conflict' || selected.outcome === 'recovery_failed') {
    throw new Error(selected.code);
  }
  if (selected.outcome === 'invalid_removed') {
    return {
      kind: 'invalid',
      storageKey: '',
      highlightCount: selected.invalidRemovedCount,
      cleanup: 'removed'
    };
  }
  if (selected.outcome !== 'claimed' || !selected.envelope || selected.envelope.mode !== 'reader') {
    return { kind: 'none' };
  }
  const stored = selected.envelope;
  const storageKey = createSessionDraftStorageKey(stored);
  const unpacked = await unpackLargeComments(stored.payload);
  const parsed = ReaderDraftPayloadSchema.safeParse(unpacked);
  if (!parsed.success) {
    const highlightCount = countStoredReaderDraftHighlights(stored.payload);
    try {
      await repository.remove({ key: storageKey });
      return { kind: 'invalid', storageKey, highlightCount, cleanup: 'removed' };
    } catch {
      return { kind: 'invalid', storageKey, highlightCount, cleanup: 'remove_failed' };
    }
  }

  const destinationSelection: ExportDestinationMetadata | null = parseExportDestinationMetadata(
    parsed.data.destination
  );
  const exportAttempt = readSessionExportAttempt(parsed.data.exportAttempt);
  if (destinationSelection && parsed.data.destination?.previewKey)
    destinationSelection.previewKey = parsed.data.destination.previewKey;
  const payload: ReaderSessionDraftPayloadV1 = {
    mode: 'reader',
    ...(exportAttempt ? { exportAttempt } : {}),
    ...restoreNotebook(unpacked),
    url: parsed.data.url,
    title: parsed.data.title,
    highlights: parsed.data.highlights,
    commentDrafts: parsed.data.commentDrafts,
    ...(destinationSelection ? { destination: destinationSelection } : {})
  };
  const { lease, legacyCleanup, ...baseEnvelope } = stored;
  const envelope: ReaderSessionDraftEnvelope = {
    ...baseEnvelope,
    mode: 'reader',
    payload,
    ...(lease ? { lease } : {}),
    ...(legacyCleanup ? { legacyCleanup } : {})
  };

  return { kind: 'loaded', draft: { envelope, storageKey, payload } };
}

export async function loadLatestReaderSessionDraftResult(
  repository: Pick<SessionDraftMessageRepository, 'selectAndClaim' | 'remove'>,
  pageUrl: string,
  initialClaimedDraft?: ReaderSessionDraftEnvelope
): Promise<LoadedReaderSessionDraftResult> {
  const result = await loadReaderDraftCandidate(repository, pageUrl, initialClaimedDraft);
  if (result.kind === 'none') {
    return {
      status: 'none',
      highlightCount: 0,
      cleanup: 'not_needed'
    };
  }
  if (result.kind === 'invalid') {
    return {
      status: 'invalid_removed',
      highlightCount: result.highlightCount,
      cleanup: result.cleanup,
      storageKey: result.storageKey
    };
  }
  return {
    status: 'loaded',
    highlightCount: result.draft.payload.highlights.length,
    cleanup: 'not_needed',
    draft: result.draft
  };
}

export function restoreReaderSessionDraftHighlights(args: {
  doc: Document;
  highlightManager: ReaderHighlightManager;
  highlights: ReaderSessionDraftHighlightPayload[];
}): RestoredReaderHighlights {
  const restored: ReaderHighlightRecord[] = [];
  const detachedHighlightIds: string[] = [];

  // Resolve live ranges before wrapping splits text nodes in the document.
  const ranges = resolveHighlightRanges(args.doc, args.highlights);
  for (const [index, storedHighlight] of args.highlights.entries()) {
    const range = ranges[index];
    const createdHighlight =
      range &&
      args.highlightManager.createHighlight({
        id: storedHighlight.id,
        range,
        selectedHtml: storedHighlight.selectedHtml,
        selectedText: storedHighlight.selectedText,
        comment: storedHighlight.comment,
        fragmentUrl: storedHighlight.fragmentUrl
      });
    range?.detach?.();

    const highlight =
      createdHighlight ??
      createDetachedReaderHighlight(
        args.doc,
        storedHighlight.id,
        storedHighlight.selectedHtml,
        storedHighlight.selectedText,
        storedHighlight.comment,
        storedHighlight.fragmentUrl,
        storedHighlight.createdAt
      );

    highlight.createdAt = storedHighlight.createdAt;
    if (storedHighlight.anchor) highlight.anchor = storedHighlight.anchor;
    restored.push(highlight);
    if (!createdHighlight) {
      detachedHighlightIds.push(storedHighlight.id);
    }
  }

  return { highlights: restored, detachedHighlightIds };
}
