import type { Messages } from '@i18n';
import type { VideoSessionMessages } from './sessionMessages';

export function mapVideoSessionMessages(msgs: Messages): VideoSessionMessages {
  return {
    panel: {
      title: msgs.videoPanelTitle,
      status: msgs.videoPanelStatus,
      counter: msgs.videoPanelCounter,
      counterZero: msgs.videoPanelCounterZero,
      add: msgs.videoPanelAdd,
      finish: msgs.videoPanelFinish,
      cancel: msgs.videoPanelCancel,
      hint: msgs.videoPanelHint,
      captureEditLabel: msgs.videoCaptureEditLabel,
      captureDeleteLabel: msgs.videoCaptureDeleteLabel,
      captureNoComment: msgs.videoCaptureNoComment,
      captureSaveLabel: msgs.videoCaptureSaveLabel,
      captureCancelLabel: msgs.videoCaptureCancelLabel,
      captureEditPlaceholder: msgs.videoCaptureEditPlaceholder,
      fragmentEditPlaceholder: msgs.readerHighlightEditPlaceholder,
      captureFocusLabel: msgs.videoCaptureFocusLabel
    },
    hintNoVideo: msgs.videoHintNoVideo,
    hintReady: msgs.videoHintReady,
    hintNoCaptures: msgs.videoHintNoCaptures,
    hintSaving: msgs.videoHintSaving,
    hintExporting: msgs.videoHintExporting,
    hintFailure: msgs.videoHintFailure,
    timestampSectionTitle: msgs.videoTimestampSectionTitle,
    fragmentSectionTitle: msgs.videoFragmentSectionTitle
  };
}
