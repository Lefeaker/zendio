import { restoreNotebook } from '../shared/panels/notebookStorage';
import { applyVideoSessionCommentDrafts } from './videoSessionDraftSync';
import type { VideoSessionDraftPayloadShape, HydratedVideoSessionDraft } from './sessionDrafts';
import type { VideoSessionDraftControllerOptions } from './videoSessionRuntimePorts';
import { videoNotebookSource } from './videoNotebookBody';
export function applyRestoredVideoDraft(
  options: VideoSessionDraftControllerOptions,
  payload: VideoSessionDraftPayloadShape,
  hydrated: HydratedVideoSessionDraft
) {
  const note = restoreNotebook(payload);
  options.state.notebook = note.notebook ?? '';
  options.state.notebookMeta = note.notebookMeta;
  options.state.notebookBase = note.notebookBase;
  options.state.notebookFootnotes = note.notebookFootnotes;
  options.state.captures = hydrated.captures;
  options.state.exportAttempt = hydrated.exportAttempt;
  applyVideoSessionCommentDrafts(options.state, hydrated.commentDrafts, {
    hydrateDom: true,
    dom: options.dom
  });
  // The controller owns the live URL and platform. The claim retains
  // draft.pageUrl separately so subsequent writes keep the original key.
  if (options.state.platform !== 'bilibili' || !options.state.storageKey) {
    options.state.platform = hydrated.platform;
    options.state.videoId = hydrated.videoId;
    options.state.videoUrl = hydrated.videoUrl || options.doc.location.href;
    options.state.canonicalUrl = hydrated.canonicalUrl || options.state.videoUrl;
  }
  options.state.videoTitle = hydrated.videoTitle || options.state.videoTitle || options.doc.title;
  if (note.notebookMeta?.detached && options.getMessages) {
    const baseline = videoNotebookSource(options.state, options.getMessages());
    options.state.notebookBase = baseline.body;
    options.state.notebookFootnotes = baseline.ids;
    delete note.notebookMeta.detached;
  }
}
