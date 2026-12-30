import type { Messages } from '../messages';

type RuntimeFallbackMessageKey =
  | 'savePartialProgress'
  | 'savePhaseNote'
  | 'savePhaseAttachments'
  | 'saveContinue'
  | 'saveContinuationUnavailable'
  | 'saveFailurePermission'
  | 'saveFailureConnection'
  | 'saveFailureValidation'
  | 'saveFailureAttachmentCapacity'
  | 'saveFailureClassification'
  | 'videoConfirmPart'
  | 'videoPartSwitching'
  | 'videoDraftOtherTab'
  | 'videoPartMissingFrame'
  | 'videoOriginalScreenshotUnavailable'
  | 'videoCacheReloadRequired'
  | 'readerUnlocatedHighlights'
  | 'saveFailureExtraction'
  | 'saveFailureWrite'
  | 'saveFailureTimeout'
  | 'folderReview'
  | 'saveFailureUnsupported'
  | 'saveFailureGeneric'
  | 'saveResultUnknown'
  | 'saveRecoveryChanged'
  | 'saveRecoverySaveAgain'
  | 'saveRecoveryConfirmSaved'
  | 'reloadButton'
  | 'runtimeReloadRequired'
  | 'sessionFinishRetry'
  | 'onboardingSupportModalAfdianLabel'
  | 'onboardingSupportModalCloseButton'
  | 'onboardingSupportModalDescription'
  | 'onboardingSupportModalTitle'
  | 'readerHighlightCancelLabel'
  | 'readerHighlightDeleteLabel'
  | 'readerHighlightEditLabel'
  | 'readerHighlightEditPlaceholder'
  | 'readerHighlightFocusLabel'
  | 'readerHighlightNoComment'
  | 'readerHighlightSaveLabel'
  | 'readerHintExporting'
  | 'readerHintFailure'
  | 'readerHintNoHighlights'
  | 'readerHintSelectionFailure'
  | 'readerPanelCancel'
  | 'readerPanelCounter'
  | 'readerPanelCounterZero'
  | 'readerPanelFinish'
  | 'readerPanelHint'
  | 'readerPanelStatus'
  | 'readerPanelTitle'
  | 'supportProgressErrorCodeSuffix'
  | 'supportProgressRecordingResult'
  | 'supportProgressReadingSettings'
  | 'supportProgressSavingDownloads'
  | 'supportProgressSelectingVault'
  | 'supportProgressSendingToObsidian'
  | 'supportProgressWritingAttachments'
  | 'supportProgressWritingNote'
  | 'supportPromptAfdianDescription'
  | 'supportPromptAfdianTitle'
  | 'supportPromptDialogLabel'
  | 'supportPromptDismiss'
  | 'supportPromptDislikeLabel'
  | 'supportPromptDislikeQrCaption'
  | 'supportPromptDislikeQrLinkLabel'
  | 'supportPromptDislikeQrPlaceholder'
  | 'supportPromptDislikeRedditLinkLabel'
  | 'supportPromptDislikeToastTitle'
  | 'supportPromptFeedbackGroupLabel'
  | 'supportPromptGithubDescription'
  | 'supportPromptGithubTitle'
  | 'supportPromptKoFiDescription'
  | 'supportPromptKoFiTitle'
  | 'supportPromptLikeLabel'
  | 'supportPromptLikeThankYou'
  | 'supportPromptReviewAcknowledgedLabel'
  | 'supportPromptReviewLinkLabel'
  | 'supportPromptStatusFailure'
  | 'supportPromptStatusFailureWithReason'
  | 'supportPromptStatusSuccess'
  | 'supportPromptStatusSuccessWithVault'
  | 'supportPromptStatusWarning'
  | 'supportPromptStatusWarningWithReason'
  | 'supportPromptTitle'
  | 'videoCaptureCancelLabel'
  | 'videoCaptureDeleteLabel'
  | 'videoCaptureEditLabel'
  | 'videoCaptureEditPlaceholder'
  | 'videoCaptureFocusLabel'
  | 'videoCaptureNoComment'
  | 'videoCaptureSaveLabel'
  | 'videoFragmentSectionTitle'
  | 'videoHintExporting'
  | 'videoHintFailure'
  | 'videoHintNoCaptures'
  | 'videoHintNoVideo'
  | 'videoHintReady'
  | 'videoHintSaving'
  | 'videoPanelAdd'
  | 'videoPanelCancel'
  | 'videoPanelCounter'
  | 'videoPanelCounterZero'
  | 'videoPanelFinish'
  | 'videoPanelHint'
  | 'videoPanelStatus'
  | 'videoPanelTitle'
  | 'videoSessionDraftTitleFallback'
  | 'videoTimestampSectionTitle';

export const RUNTIME_FALLBACK_MESSAGES = {
  savePartialProgress:
    'Confirmed {confirmed}/{total} attachments. Uncertain stage: {stage}. Check the destination before continuing; the uncertain file may already exist.',
  savePhaseNote: 'note',
  savePhaseAttachments: 'attachment',
  saveContinue: 'Checked, continue remaining save',
  saveContinuationUnavailable:
    'The original export snapshot or destination is unavailable or changed. Your content is kept. Check previous files before starting a new export.',

  saveFailurePermission: 'Access was denied. Check folder permissions and try again.',
  saveFailureConnection: 'Cannot connect. Check the connection and try again.',
  saveFailureValidation: 'Check the content and save destination, then try again.',
  saveFailureAttachmentCapacity:
    'Too many or too large attachments. Remove some screenshots or split this export.',
  saveFailureClassification:
    'Content classification failed. Check classification settings and try again.',
  videoConfirmPart: 'Confirm this frame belongs to {part}',
  videoPartSwitching: 'Switching parts. Please wait.',
  videoDraftOtherTab:
    'This video has notes in another tab. Return there to continue the same draft.',
  videoPartMissingFrame:
    'Screenshot missing. Return to this part or turn off the screenshot dot before saving.',
  videoOriginalScreenshotUnavailable:
    'Original screenshot unavailable. Select its dot to omit it. Select again to capture a new frame.',
  videoCacheReloadRequired:
    'Screenshots unavailable. Copy your notes, reload Zendio on the Extensions page, then reload this page.',
  readerUnlocatedHighlights:
    'Some quotes could not be located automatically. They are kept separately.',
  saveFailureExtraction: 'Content could not be prepared. Keep your edits and try again.',
  saveFailureWrite: 'The file could not be written. Check the destination and try again.',
  saveFailureTimeout: 'The request timed out. Keep your edits and check the destination.',
  folderReview: 'Check the previous folder or choose a destination',
  saveFailureUnsupported: 'This save method is unavailable. Choose another destination.',
  saveFailureGeneric: 'Saving failed. Your draft is kept; you can edit it and try again.',
  saveResultUnknown:
    'The save result is unknown. Your draft is kept. Check the destination before saving again to avoid duplicates. You can continue editing.',
  saveRecoveryChanged:
    'This draft changed after that save. The newer content is kept; save it as a new version.',
  saveRecoverySaveAgain: 'Checked, save again',
  saveRecoveryConfirmSaved: 'I checked: file is saved',

  reloadButton: '🔄 Reload',
  runtimeReloadRequired: 'Zendio was reloaded. Copy any unsaved notes, then reload this page.',
  sessionFinishRetry: 'Please retry Finish or Cancel to finish closing this session.',
  onboardingSupportModalAfdianLabel: 'WeChat Reward',
  onboardingSupportModalCloseButton: 'Close',
  onboardingSupportModalDescription:
    'Development is not easy. If this plugin helps you, welcome to support through the following ways:',
  onboardingSupportModalTitle: 'Thank You for Your Support',
  readerHighlightCancelLabel: 'Cancel',
  readerHighlightDeleteLabel: 'Remove highlight',
  readerHighlightEditLabel: 'Edit note',
  readerHighlightEditPlaceholder: 'Edit the note here...',
  readerHighlightFocusLabel: 'Jump to highlight {index}',
  readerHighlightNoComment: 'No note yet',
  readerHighlightSaveLabel: 'Save note',
  readerHintExporting: 'Generating Markdown...',
  readerHintFailure: 'Export failed, please try again later.',
  readerHintNoHighlights: 'No highlights yet. Select some text first.',
  readerHintSelectionFailure: 'Failed to highlight, please try again.',
  readerPanelCancel: 'Cancel',
  readerPanelCounter: 'Collected {count} highlights',
  readerPanelCounterZero: 'Collected 0 highlights',
  readerPanelFinish: 'Finish & export',
  readerPanelHint:
    'Tip: release the mouse to open the annotation dialog; leave it blank to save highlight only.',
  readerPanelStatus: 'Select text to highlight and annotate',
  readerPanelTitle: 'Reading session active',
  supportProgressErrorCodeSuffix: ' (code: {code})',
  supportProgressRecordingResult: 'Recording result',
  supportProgressReadingSettings: 'Reading settings and categories',
  supportProgressSavingDownloads: 'Saving to Downloads',
  supportProgressSelectingVault: 'Selecting Obsidian vault',
  supportProgressSendingToObsidian: 'Sending to Obsidian',
  supportProgressWritingAttachments: 'Writing attachments',
  supportProgressWritingNote: 'Writing note',
  supportPromptAfdianDescription: 'Scan the WeChat reward code to support the project.',
  supportPromptAfdianTitle: 'WeChat Reward',
  supportPromptDialogLabel: 'Support Zendio',
  supportPromptDismiss: 'Click anywhere outside to close',
  supportPromptDislikeLabel: 'Thumbs down',
  supportPromptDislikeQrCaption: 'Scan with Xiaohongshu to join the group',
  supportPromptDislikeQrLinkLabel: 'Xiaohongshu',
  supportPromptDislikeQrPlaceholder: 'QR code unavailable',
  supportPromptDislikeRedditLinkLabel: 'Reddit',
  supportPromptDislikeToastTitle: 'Share your feedback',
  supportPromptFeedbackGroupLabel: 'Quick feedback',
  supportPromptGithubDescription: 'File feedback',
  supportPromptGithubTitle: 'GitHub',
  supportPromptKoFiDescription: 'Buy me a coffee',
  supportPromptKoFiTitle: 'Ko-fi',
  supportPromptLikeLabel: 'Thumbs up',
  supportPromptLikeThankYou: 'Thanks for the encouragement!',
  supportPromptReviewAcknowledgedLabel: 'I already left a review',
  supportPromptReviewLinkLabel: 'Write a review',
  supportPromptStatusFailure: 'Send failed',
  supportPromptStatusFailureWithReason: 'Send failed, {reason}',
  supportPromptStatusSuccess: 'Send succeeded',
  supportPromptStatusSuccessWithVault: 'Successfully sent to {vault}',
  supportPromptStatusWarning: 'Saved, but classification fell back',
  supportPromptStatusWarningWithReason: 'Saved, but classification failed: {reason}',
  supportPromptTitle: 'Support Zendio',
  videoCaptureCancelLabel: 'Cancel',
  videoCaptureDeleteLabel: 'Remove capture',
  videoCaptureEditLabel: 'Edit note',
  videoCaptureEditPlaceholder: 'Add a note for this timestamp...',
  videoCaptureFocusLabel: 'Jump to capture {index}',
  videoCaptureNoComment: 'No note yet',
  videoCaptureSaveLabel: 'Save note',
  videoFragmentSectionTitle: 'Captured fragments',
  videoHintExporting: 'Generating Markdown export...',
  videoHintFailure: 'Something went wrong. Please try again.',
  videoHintNoCaptures: 'No captures yet. Start by clicking the + button.',
  videoHintNoVideo: 'Waiting for video element to be ready...',
  videoHintReady: 'Click + to capture current timestamp. Notes are saved automatically.',
  videoHintSaving: 'Saving capture...',
  videoPanelAdd: 'Capture current timestamp',
  videoPanelCancel: 'Cancel',
  videoPanelCounter: 'Saved {count} entries',
  videoPanelCounterZero: 'Saved 0 entries',
  videoPanelFinish: 'Finish & export',
  videoPanelHint:
    'Tip: Selecting text adds it automatically; press Enter twice to save notes, Esc to cancel.',
  videoPanelStatus: 'Capture timestamps and quick notes',
  videoPanelTitle: 'Video capture mode',
  videoSessionDraftTitleFallback: 'Video Capture',
  videoTimestampSectionTitle: 'Video timestamps'
} satisfies Pick<Messages, RuntimeFallbackMessageKey>;

export const VIDEO_TITLE_FALLBACK = RUNTIME_FALLBACK_MESSAGES.videoSessionDraftTitleFallback;
