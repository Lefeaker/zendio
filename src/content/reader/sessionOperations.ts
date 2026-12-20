import { isDraftTooLarge } from '../sessionDrafts/sessionDraftPersister';
import { restoreHighlightWrappers, snapshotHighlightWrappers } from './sessionOperationSelection';
import { selectionAnchor } from './sessionDraftTextResolver';
import { notebookFields, notebookBody } from '@content/shared/panels/notebookDocument';
import {
  createSessionExportAttempt,
  prepareSessionExportDispatch,
  sessionExportSnapshotId
} from '../../shared/sessionDrafts/exportAttempt';
import {
  ClipSaveError,
  createClipSaveFailure,
  preserveClipAttachmentProgress
} from '../../shared/types/clipResult';
import {
  clearSessionExportNotice,
  showSessionExportNotice
} from '../shared/panels/sessionPanelRecovery';
import { createReaderSessionDraftPayload } from './sessionDraftPayload';
import { bucketCount } from '@shared/analytics/featureTimer';
import { createClipperExportIdentity } from '../clipper/utils/datetime';
import { generateTextFragmentUrl } from '../clipper/utils/textFragment';
import { clearReaderSession } from '../runtime/contentSessionRegistry';
import { clearHighlightThemeState } from '../shared/highlightThemeState';
import type { ReaderHighlightRecord } from './services/highlightManager';
import type { ReaderSelectionPayload } from './services/selectionController';
import { isNodeInsideReaderUi } from './sessionDom';
import { resolveReaderFailureCategory } from './sessionOperationFailures';
import {
  createDetachedReaderHighlight,
  restoreSelection,
  snapshotSelection
} from './sessionOperationSelection';
import { resolveReaderExportDestination, trackReaderUsageEvent } from './sessionOperationTelemetry';
import { createReaderHighlightId } from './sessionState';
import type { ReaderSessionOperationContext } from './sessionOperationContext';
export { createDetachedReaderHighlight } from './sessionOperationSelection';
export { trackReaderUsageEvent } from './sessionOperationTelemetry';

export type { ReaderSessionOperationContext } from './sessionOperationContext';

export function handleReaderSessionSelection(
  context: ReaderSessionOperationContext,
  payload: ReaderSelectionPayload
): Promise<void> {
  if (
    context.state.ending ||
    context.state.disconnected ||
    context.state.saving ||
    context.state.exporting ||
    context.state.exportDispatched
  ) {
    return Promise.resolve();
  }

  if (context.isOriginalDocument?.() === false) {
    context.panelCoordinator.showOriginalPage(context.url);
    return Promise.resolve();
  }
  context.state.handlingSelection = true;

  return (async () => {
    try {
      await addReaderHighlightFromRange(
        context,
        payload.range,
        payload.selectedHtml,
        payload.selectedText,
        ''
      );
    } catch (error) {
      console.error('[ReaderSession] Failed to capture selection:', error);
      context.panelCoordinator.applyHint('selectionFailure', context.state.highlights.length);
    } finally {
      context.state.handlingSelection = false;
    }
  })();
}

export async function handleReaderSessionMouseUp(
  context: ReaderSessionOperationContext,
  event: MouseEvent
): Promise<void> {
  if (
    context.state.handlingSelection ||
    context.state.exportDispatched ||
    context.state.exporting ||
    context.state.saving ||
    event.button !== 0
  ) {
    return;
  }

  const selection = context.doc.defaultView?.getSelection() ?? window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return;
  }

  if (
    isNodeInsideReaderUi(
      selection.anchorNode,
      context.panelCoordinator.getElement(),
      context.doc
    ) ||
    isNodeInsideReaderUi(selection.focusNode, context.panelCoordinator.getElement(), context.doc)
  ) {
    selection.removeAllRanges();
    return;
  }

  const selectedText = selection.toString().trim();
  if (!selectedText) {
    selection.removeAllRanges();
    return;
  }

  const range = selection.getRangeAt(0).cloneRange();
  const container = context.doc.createElement('div');
  container.appendChild(range.cloneContents());

  await handleReaderSessionSelection(context, {
    range,
    selectedHtml: container.innerHTML,
    selectedText,
    event
  });
}

export function applyReaderHighlightFromRange(
  context: ReaderSessionOperationContext,
  range: Range,
  selectedHtml: string,
  selectedText: string,
  comment: string
): ReaderHighlightRecord {
  if (context.isOriginalDocument?.() === false) throw new Error('READER_SOURCE_CHANGED');
  const id = createReaderHighlightId();
  const fragmentUrl = generateTextFragmentUrl(context.url, selectedText);
  const highlight =
    context.highlightManager.createHighlight({
      id,
      range,
      selectedHtml,
      selectedText,
      comment,
      fragmentUrl
    }) ??
    createDetachedReaderHighlight(
      context.doc,
      id,
      selectedHtml,
      selectedText,
      comment,
      fragmentUrl
    );

  const anchor = selectionAnchor(highlight.wrapper, selectedText);
  if (anchor) highlight.anchor = anchor;
  context.state.highlights.push(highlight);
  syncReaderHighlightsUi(context, { focusHighlightId: highlight.id });
  context.panelCoordinator.applyHint('panel', context.state.highlights.length);
  return highlight;
}

export async function addReaderHighlightFromRange(
  context: ReaderSessionOperationContext,
  range: Range,
  selectedHtml: string,
  selectedText: string,
  comment: string,
  options: { clearSelectionOnCommit?: boolean } = {}
): Promise<boolean> {
  const clearSelectionOnCommit = options.clearSelectionOnCommit ?? true;
  if (!context.runDraftMutation || !context.persistDraftMutation) {
    applyReaderHighlightFromRange(context, range, selectedHtml, selectedText, comment);
    queueReaderDraftPersistence(context);
    if (clearSelectionOnCommit) {
      context.doc.defaultView?.getSelection()?.removeAllRanges();
    }
    void trackReaderUsageEvent(context, 'reader_highlight_added', {
      selection_length_bucket: bucketCount(selectedText.length),
      highlight_count_bucket: bucketCount(context.state.highlights.length)
    });
    return true;
  }

  return context.runDraftMutation({
    apply: () => {
      const highlight = applyReaderHighlightFromRange(
        context,
        range,
        selectedHtml,
        selectedText,
        comment
      );
      const highlightAddedParams = {
        selection_length_bucket: bucketCount(selectedText.length),
        highlight_count_bucket: bucketCount(context.state.highlights.length)
      } as const;
      return { highlight, highlightAddedParams };
    },
    save: () => context.persistDraftMutation?.() ?? Promise.resolve(),
    commit: ({ highlightAddedParams }) => {
      if (clearSelectionOnCommit) {
        context.doc.defaultView?.getSelection()?.removeAllRanges();
      }
      void trackReaderUsageEvent(context, 'reader_highlight_added', highlightAddedParams);
    },
    rollback: ({ highlight }) => {
      removeHighlightFromState(context.state.highlights, highlight.id);
      context.highlightManager.unwrapHighlight(highlight);
      syncReaderHighlightsUi(context);
      context.panelCoordinator.applyHint('failure', context.state.highlights.length);
    },
    onSaveError: (error) => {
      console.warn('[ReaderSession] Failed to persist highlighted selection:', error);
    }
  });
}

export async function ingestExternalReaderHighlight(
  context: ReaderSessionOperationContext,
  payload: { range: Range; selectedHtml: string; selectedText: string; comment: string }
): Promise<boolean> {
  if (context.isOriginalDocument?.() === false) {
    context.panelCoordinator.showOriginalPage(context.url);
    return false;
  }
  const selectionSnapshot = snapshotSelection(context.doc);

  if (!context.runDraftMutation || !context.persistDraftMutation) {
    context.doc.defaultView?.getSelection()?.removeAllRanges();
    applyReaderHighlightFromRange(
      context,
      payload.range,
      payload.selectedHtml,
      payload.selectedText,
      payload.comment
    );
    queueReaderDraftPersistence(context);
    void trackReaderUsageEvent(context, 'reader_highlight_added', {
      selection_length_bucket: bucketCount(payload.selectedText.length),
      highlight_count_bucket: bucketCount(context.state.highlights.length)
    });
    return true;
  }

  return context.runDraftMutation({
    apply: () => {
      const highlight = applyReaderHighlightFromRange(
        context,
        payload.range,
        payload.selectedHtml,
        payload.selectedText,
        payload.comment
      );
      context.doc.defaultView?.getSelection()?.removeAllRanges();
      const highlightAddedParams = {
        selection_length_bucket: bucketCount(payload.selectedText.length),
        highlight_count_bucket: bucketCount(context.state.highlights.length)
      } as const;
      return { highlight, highlightAddedParams, selectionSnapshot };
    },
    save: () => context.persistDraftMutation?.() ?? Promise.resolve(),
    commit: ({ highlightAddedParams }) => {
      void trackReaderUsageEvent(context, 'reader_highlight_added', highlightAddedParams);
    },
    rollback: ({ highlight, selectionSnapshot }) => {
      removeHighlightFromState(context.state.highlights, highlight.id);
      context.highlightManager.unwrapHighlight(highlight);
      syncReaderHighlightsUi(context);
      restoreSelection(context.doc, selectionSnapshot);
      context.panelCoordinator.applyHint('failure', context.state.highlights.length);
    },
    onSaveError: (error) => {
      console.warn('[ReaderSession] Failed to persist external highlight:', error);
    }
  });
}

function readerExportSnapshotId(context: ReaderSessionOperationContext): string {
  return sessionExportSnapshotId({
    ...notebookFields(context.state),
    ...createReaderSessionDraftPayload({
      highlights: context.state.highlights,
      commentDrafts: context.panelCoordinator.snapshotCommentDrafts(),
      retentionPolicy: { maxItemsPerPage: null }
    }),
    destination: context.getExportDestinationMetadata?.() ?? null,
    title: context.doc.title,
    url: context.url,
    mode: context.state.readingConfig.exportMode
  });
}

export function showReaderExportRecovery(context: ReaderSessionOperationContext): void {
  showSessionExportNotice(
    context.doc,
    'reader',
    'saveResultUnknown',
    context.resumeExport,
    context.state.exportAttempt,
    Boolean(context.state.frozenExportPayload)
  );
}

export async function finishReaderSession(
  context: ReaderSessionOperationContext,
  loadReadingConfig: () => Promise<
    ReturnType<typeof import('./sessionState').resolveReadingConfig>
  >,
  applyReadingConfig: (
    config: ReturnType<typeof import('./sessionState').resolveReadingConfig>
  ) => void
): Promise<void> {
  if (context.state.exporting) {
    return;
  }

  if (
    !context.state.exportDispatched &&
    !context.state.exportAttempt &&
    context.isOriginalDocument?.() === false
  ) {
    context.panelCoordinator.showOriginalPage(context.url);
    return;
  }
  if (!context.state.highlights.length && !notebookBody('', context.state, []).trim()) {
    context.panelCoordinator.applyHint('noHighlights', 0);
    return;
  }

  const previousAttempt = context.state.exportAttempt;
  const recoveryAction = context.state.exportRecoveryAction;
  context.state.exportRecoveryAction = undefined;
  if (previousAttempt && !context.state.exportDispatched) {
    if (recoveryAction === 'continue') {
      if (
        !context.state.frozenExportPayload ||
        !previousAttempt.attachmentProgress ||
        previousAttempt.attachmentProgress.blocked ||
        readerExportSnapshotId(context) !== previousAttempt.snapshotId
      ) {
        showSessionExportNotice(
          context.doc,
          'reader',
          'saveContinuationUnavailable',
          context.resumeExport,
          previousAttempt
        );
        return;
      }
    } else if (recoveryAction === 'save-again') {
      context.state.exportAttempt = undefined;
      context.state.frozenExportPayload = undefined;
    } else if (recoveryAction === 'confirm-saved' || previousAttempt.outcome === 'saved') {
      if (readerExportSnapshotId(context) !== previousAttempt.snapshotId) {
        context.state.exportAttempt = undefined;
        context.state.frozenExportPayload = undefined;
        await context.persistExportAttempt?.();
        showSessionExportNotice(context.doc, 'reader', 'saveRecoveryChanged');
        return;
      }
      context.state.exportDispatched = true;
      context.state.frozenExportPayload = undefined;
    } else {
      showReaderExportRecovery(context);
      return;
    }
  }
  clearSessionExportNotice(context.doc, 'reader');
  let writeRequested = false;
  context.state.exporting = true;
  context.panelCoordinator.applyHint('exporting', context.state.highlights.length);
  context.dependencies.showSupportProgress?.({
    value: 10,
    message: {
      key: 'supportProgressReaderPreparing',
      fallback: 'Preparing reader export'
    }
  });

  try {
    let exportDestination = context.getExportDestinationMetadata?.();
    if (!context.state.exportDispatched) {
      let attempt = previousAttempt;
      let payload = context.state.frozenExportPayload;
      if (recoveryAction !== 'continue') {
        applyReadingConfig(await loadReadingConfig());
        await context.refreshDestinationPreview?.();
        exportDestination = context.getExportDestinationMetadata?.();
        const targetPreview = context.getExportTargetPreview?.();
        const exportTarget = targetPreview
          ? { label: targetPreview.label, path: targetPreview.path }
          : undefined;
        context.dependencies.showSupportProgress?.({
          value: 24,
          message: {
            key: 'supportProgressReaderOrganizing',
            fallback: 'Organizing highlights'
          }
        });
        if (context.isOriginalDocument?.() === false) throw new Error('READER_SOURCE_CHANGED');
        const highlights = context.dependencies.exporter.prepareHighlights(
          context.state.highlights,
          context.highlightManager
        );
        const note = notebookFields(context.state);
        if (note.notebookMeta?.reader) {
          for (const [index, h] of highlights.entries()) {
            const record = context.state.highlights[index];
            if (record?.id === h.id && record?.selectedText) h.selectedText = record.selectedText;
          }
        }
        const snapshotId = readerExportSnapshotId(context);
        const pageTitle = context.doc.title || new URL(context.url).hostname;
        const documentClone =
          context.state.readingConfig.exportMode === 'full' && note.notebookBase === undefined
            ? (context.doc.cloneNode(true) as Document)
            : undefined;

        if (documentClone) {
          context.dependencies.exporter.applyTokens(documentClone, highlights);
        }

        context.dependencies.showSupportProgress?.({
          value: 32,
          message: {
            key: 'supportProgressReaderGenerating',
            fallback: 'Generating reader note'
          }
        });
        const identity = context.state.exportIdentity;
        attempt = createSessionExportAttempt(snapshotId, exportTarget, identity.operationId);
        const params = {
          titleTimestamp: identity.exportStartedAt,
          exportIdentity: { operationId: attempt.operationId, exportStartedAt: attempt.startedAt },
          mode: context.state.readingConfig.exportMode,
          pageTitle,
          pageUrl: context.url,
          highlights
        };
        if (note.notebookBase !== undefined) {
          const { buildEditedReaderPayload } = await import('./readerNotebook');
          payload = await buildEditedReaderPayload(params, note, params.mode);
        } else {
          payload = await context.dependencies.exporter.buildMarkdown({
            ...params,
            ...(documentClone && { documentClone })
          });
          if (note.notebook !== undefined) {
            const { appendLegacyNotebook } = await import('./readerNotebook');
            await appendLegacyNotebook(payload, note);
          }
        }
        if (exportDestination) {
          payload.meta = {
            ...payload.meta,
            exportDestination
          };
        }

        context.dependencies.showSupportProgress?.({
          value: 36,
          message: {
            key: 'supportProgressReaderSending',
            fallback: 'Sending to Obsidian'
          }
        });
        context.state.exportAttempt = attempt;
        payload.meta = {
          ...payload.meta,
          pathTimestamp: identity.exportStartedAt,
          operationId: attempt.operationId,
          exportStartedAt: attempt.startedAt
        };
        context.state.frozenExportPayload = payload;
      }
      if (!attempt || !payload) throw new Error('CLIP_EXPORT_SNAPSHOT_UNAVAILABLE');
      context.state.exportAttempt = prepareSessionExportDispatch(attempt);
      await context.persistExportAttempt?.();
      // A later fresh export must never reuse a dispatched operation, even if
      // the acknowledgement is lost. Continuation still uses the frozen attempt.
      context.state.exportIdentity = createClipperExportIdentity();
      writeRequested = true;
      await context.dependencies.dispatchClipResult(
        recoveryAction === 'continue' && attempt.attachmentProgress
          ? {
              ...payload,
              meta: { ...payload.meta, attachmentProgress: attempt.attachmentProgress }
            }
          : payload
      );
      if (readerExportSnapshotId(context) !== attempt.snapshotId) {
        context.state.exportAttempt = undefined;
        context.state.frozenExportPayload = undefined;
        await context.persistExportAttempt?.();
        await context.refreshDestinationPreview?.();
        showSessionExportNotice(context.doc, 'reader', 'saveRecoveryChanged');
        context.state.exporting = false;
        return;
      }
      context.state.exportDispatched = true;
      context.state.exportAttempt = { ...attempt, outcome: 'saved' };
      await context.persistExportAttempt?.();
      context.state.frozenExportPayload = undefined;
    }
    const terminalized = (await context.finalizeTerminalDraft?.('exported')) ?? true;
    if (!terminalized) {
      context.dependencies.showSupportProgress?.({
        value: 100,
        variant: 'failure'
      });
      context.panelCoordinator.applyHint('failure', context.state.highlights.length);
      context.state.exporting = false;
      return;
    }
    void trackReaderUsageEvent(context, 'reader_exported', {
      destination: resolveReaderExportDestination(exportDestination),
      duration_bucket: context.state.analyticsTimer?.durationBucket() ?? 'under_100ms',
      highlight_count_bucket: bucketCount(context.state.highlights.length)
    });
    cleanupReaderSession(context);
    await context.disposeDraftPersistence?.();
  } catch (error) {
    console.error('[ReaderSession] Export failed:', error);
    const failure = preserveClipAttachmentProgress(
      error instanceof ClipSaveError
        ? error.result
        : createClipSaveFailure(
            writeRequested ? 'unknown' : 'failed',
            resolveReaderFailureCategory(error)
          ),
      recoveryAction === 'continue'
        ? (writeRequested ? context.state.exportAttempt : previousAttempt)?.attachmentProgress
        : undefined
    );
    if (failure.attachmentProgress && context.state.exportAttempt) {
      context.state.exportAttempt = {
        ...context.state.exportAttempt,
        attachmentProgress: failure.attachmentProgress
      };
      if (failure.attachmentProgress.blocked) context.state.frozenExportPayload = undefined;
      await context.persistExportAttempt?.().catch(() => undefined);
    }
    if (
      !context.state.exportDispatched &&
      failure.outcome === 'failed' &&
      !failure.attachmentProgress
    ) {
      context.state.exportAttempt = undefined;
      context.state.frozenExportPayload = undefined;
      await context.persistExportAttempt?.().catch(() => undefined);
    }
    if (writeRequested && !context.state.exportDispatched)
      await context.refreshDestinationPreview?.();
    if (!context.state.exportDispatched)
      showSessionExportNotice(
        context.doc,
        'reader',
        !writeRequested && failure.message.key === 'saveFailureGeneric'
          ? 'saveFailureWrite'
          : failure.message.key,
        failure.outcome === 'unknown' ? context.resumeExport : undefined,
        context.state.exportAttempt,
        Boolean(context.state.frozenExportPayload)
      );
    void trackReaderUsageEvent(context, 'reader_export_failed', {
      destination: resolveReaderExportDestination(context.getExportDestinationMetadata?.()),
      failure_category: resolveReaderFailureCategory(error)
    });
    context.dependencies.showSupportProgress?.({
      value: 100,
      variant: 'failure'
    });
    context.panelCoordinator.applyHint('failure', context.state.highlights.length);
    context.state.exporting = false;
  }
}

export async function cancelReaderSession(
  context: ReaderSessionOperationContext,
  source?: 'button'
): Promise<void> {
  if (context.state.exporting) {
    return;
  }
  context.state.exporting = true;
  const terminalized =
    (await context.finalizeTerminalDraft?.(
      context.state.exportDispatched ? 'exported' : 'discarded',
      source
    )) ?? true;
  if (!terminalized) {
    context.state.exporting = false;
    context.panelCoordinator.applyHint('failure', context.state.highlights.length);
    return;
  }
  void trackReaderUsageEvent(context, 'reader_session_cancelled', {
    duration_bucket: context.state.analyticsTimer?.durationBucket() ?? 'under_100ms'
  });
  cleanupReaderSession(context);
  void context.disposeDraftPersistence?.().catch((error) => {
    console.warn(
      '[ReaderSession] Failed to dispose session draft persistence after cancel:',
      error
    );
  });
}

export function cleanupReaderSession(context: ReaderSessionOperationContext): void {
  context.lifecycle.cleanup();
  context.state.stopReadingConfigWatcher?.();
  context.state.stopReadingConfigWatcher = null;

  for (const highlight of context.state.highlights) {
    context.highlightManager.unwrapHighlight(highlight);
  }
  context.state.highlights = [];

  clearReaderSession(context.session, context.doc);
  context.state.exporting = false;
  context.state.exportDispatched = false;
  context.state.exportAttempt = undefined;
  context.state.exportRecoveryAction = undefined;
  context.state.frozenExportPayload = undefined;
  context.state.ending = false;
  context.state.saving = false;
  context.state.handlingSelection = false;
  context.state.analyticsTimer = null;
  context.state.analyticsSource = 'unknown';
  clearHighlightThemeState(context.doc);

  if (context.state.highlightFocusTimeout !== null) {
    context.doc.defaultView?.clearTimeout(context.state.highlightFocusTimeout);
    context.state.highlightFocusTimeout = null;
  }

  context.doc.defaultView?.getSelection()?.removeAllRanges();
}

export function focusReaderHighlight(context: ReaderSessionOperationContext, id: string): void {
  const highlight = findReaderHighlight(context.state.highlights, id);
  if (!highlight) {
    return;
  }

  context.state.highlightFocusTimeout = context.highlightManager.focusHighlight(
    highlight,
    context.state.highlightFocusTimeout,
    context.doc.defaultView ?? window
  );
}

export async function removeReaderHighlight(
  context: ReaderSessionOperationContext,
  id: string
): Promise<boolean> {
  if (context.state.exporting || context.state.exportDispatched) {
    return true;
  }

  const index = context.state.highlights.findIndex((highlight) => highlight.id === id);
  if (index === -1) {
    return true;
  }

  if (!context.runDraftMutation || !context.persistDraftMutation) {
    const [removed] = context.state.highlights.splice(index, 1);
    context.highlightManager.unwrapHighlight(removed);
    syncReaderHighlightsUi(context);
    context.panelCoordinator.clearCommentDraft(id);
    context.panelCoordinator.applyHint(
      context.state.highlights.length ? 'panel' : 'noHighlights',
      context.state.highlights.length
    );
    queueReaderDraftPersistence(context);
    return true;
  }

  return context.runDraftMutation({
    apply: () => {
      const editingSnapshot = context.panelCoordinator.snapshotEditingState();
      const draftSnapshot = context.panelCoordinator.snapshotCommentDrafts()[id];
      const [removed] = context.state.highlights.splice(index, 1);
      const wrapperSnapshots = snapshotHighlightWrappers(removed);
      context.highlightManager.unwrapHighlight(removed);
      syncReaderHighlightsUi(context);
      context.panelCoordinator.clearCommentDraft(id);
      context.panelCoordinator.applyHint(
        context.state.highlights.length ? 'panel' : 'noHighlights',
        context.state.highlights.length
      );
      return {
        removed,
        wrapperSnapshots,
        draftSnapshot,
        editingSnapshot
      };
    },
    save: () => context.persistDraftMutation?.() ?? Promise.resolve(),
    rollback: ({
      removed,
      wrapperSnapshots,
      draftSnapshot: nextDraftSnapshot,
      editingSnapshot
    }) => {
      restoreHighlightWrappers(wrapperSnapshots);
      context.state.highlights.splice(index, 0, removed);
      syncReaderHighlightsUi(context);
      restoreCommentDraft(context, id, nextDraftSnapshot);
      context.panelCoordinator.restoreEditingState(editingSnapshot);
      context.panelCoordinator.applyHint('failure', context.state.highlights.length);
    },
    onSaveError: (error) => {
      console.warn('[ReaderSession] Failed to save highlight removal:', error);
    }
  });
}

export async function submitReaderHighlightEdit(
  context: ReaderSessionOperationContext,
  id: string,
  nextComment: string
): Promise<boolean> {
  if (context.state.exporting || context.state.exportDispatched) {
    return true;
  }

  const highlight = findReaderHighlight(context.state.highlights, id);
  if (!highlight) {
    context.panelCoordinator.stopEditing();
    return true;
  }

  const panel = context.panelCoordinator;
  const applyComment = () => {
    context.highlightManager.updateComment(highlight, nextComment);
    syncReaderHighlightsUi(context);
  };
  if (!context.runDraftMutation || !context.persistDraftMutation) {
    applyComment();
    panel.clearCommentDraft(id);
    panel.applyHint('panel', context.state.highlights.length);
    panel.finishEditing();
    queueReaderDraftPersistence(context);
    return true;
  }

  const submittedDraft = panel.snapshotCommentDrafts()[id];
  const ownsEditor = () => {
    const active = panel.snapshotEditingState().editingHighlightId;
    return !active || active === id;
  };
  return context.runDraftMutation({
    apply: () => {
      // While this edit waited in the queue, the user could have kept typing.
      const draft = panel.snapshotCommentDrafts()[id];
      const previousComment = highlight.comment;
      const previousFootnoteIndex = highlight.footnoteIndex;
      const editing = panel.snapshotEditingState();
      applyComment();
      if (draft === submittedDraft) panel.clearCommentDraft(id);
      // Typing the previous canonical value removes the draft, but keeps that text.
      else if (draft === undefined) panel.restoreCommentDraft(id, previousComment);
      panel.applyHint('panel', context.state.highlights.length);
      return { draft, editing, previousComment, previousFootnoteIndex };
    },
    save: () => context.persistDraftMutation?.() ?? Promise.resolve(),
    commit: () => {
      if (ownsEditor() && panel.snapshotCommentDrafts()[id] === undefined) panel.finishEditing();
    },
    rollback: ({ draft, editing, previousComment, previousFootnoteIndex }, failure) => {
      const latest = panel.snapshotCommentDrafts()[id];
      context.highlightManager.assignFootnote(highlight, previousComment, previousFootnoteIndex);
      syncReaderHighlightsUi(context);
      panel.restoreCommentDraft(id, latest ?? draft);
      if (ownsEditor()) panel.restoreEditingState(editing);
      panel.applyHint(
        failure?.reason === 'error' && isDraftTooLarge(failure.error) ? 'draftTooLarge' : 'failure',
        context.state.highlights.length
      );
    },
    onSaveError: (error) => {
      console.warn('[ReaderSession] Failed to save highlight edit:', error);
    }
  });
}

function syncReaderHighlightsUi(
  context: ReaderSessionOperationContext,
  options: { focusHighlightId?: string | null } = {}
): void {
  context.highlightManager.sortByDocumentOrder(context.state.highlights);
  context.panelCoordinator.updateHighlights(context.state.highlights, options);
}

function queueReaderDraftPersistence(context: ReaderSessionOperationContext): void {
  if (!context.persistDraftMutation) {
    return;
  }
  void context.persistDraftMutation().catch((error) => {
    console.warn('[ReaderSession] Failed to persist session draft:', error);
  });
}

function findReaderHighlight(
  highlights: ReaderHighlightRecord[],
  id: string
): ReaderHighlightRecord | undefined {
  return highlights.find((highlight) => highlight.id === id);
}

function removeHighlightFromState(highlights: ReaderHighlightRecord[], id: string): void {
  const index = highlights.findIndex((highlight) => highlight.id === id);
  if (index !== -1) {
    highlights.splice(index, 1);
  }
}

function restoreCommentDraft(
  context: ReaderSessionOperationContext,
  id: string,
  draftSnapshot: string | undefined
): void {
  context.panelCoordinator.restoreCommentDraft(id, draftSnapshot);
}
