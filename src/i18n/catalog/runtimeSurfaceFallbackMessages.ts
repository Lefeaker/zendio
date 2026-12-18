import type { Messages } from '../messages';

type RuntimeSurfaceFallbackMessageKey =
  | 'learningUpdateDismissed'
  | 'learningUpdateTitle'
  | 'learningUpdateDescription'
  | 'learningUpdateStart'
  | 'learningUpdateDismiss'
  | 'learningUpdateSaveError'
  | 'settingsTitle'
  | 'infoDialogConfirm'
  | 'sessionClippings'
  | 'sessionNotebook'
  | 'sessionPanelGuideTitle'
  | 'sessionPanelGuideResize'
  | 'sessionPanelGuideSettings'
  | 'addToReaderButton'
  | 'clipSelection'
  | 'clipSelectionVideo'
  | 'commentPlaceholder'
  | 'readerPanelTitle'
  | 'readerPanelStatus'
  | 'readerPanelFinish'
  | 'readerPanelCancel'
  | 'readerPanelCounter'
  | 'readerPanelCounterZero'
  | 'readerHighlightEditPlaceholder'
  | 'readerHighlightSaveLabel'
  | 'readerHighlightDeleteLabel'
  | 'videoPanelTitle'
  | 'videoPanelStatus'
  | 'videoPanelAdd'
  | 'videoPanelFinish'
  | 'videoPanelCancel'
  | 'videoPanelScreenshotCount'
  | 'videoPanelCounter'
  | 'videoPanelCounterZero'
  | 'videoCaptureEditPlaceholder'
  | 'videoCaptureDeleteLabel'
  | 'supportPromptTitle'
  | 'supportPromptLikeLabel'
  | 'supportPromptDislikeLabel'
  | 'contactModalCloseButton'
  | 'supportPromptDismiss'
  | 'supportPromptStatusFailure'
  | 'supportPromptStatusWarning'
  | 'supportPromptStatusSuccessWithVault'
  | 'supportPromptStatusSuccess'
  | 'supportPromptKoFiTitle'
  | 'supportPromptKoFiDescription'
  | 'supportPromptAfdianTitle'
  | 'supportPromptAfdianDescription'
  | 'supportPromptGithubTitle'
  | 'supportPromptGithubDescription'
  | 'schemaRuntimeAiSummaryBadge'
  | 'schemaRuntimeClipperTitle'
  | 'schemaRuntimeClipperDescription'
  | 'schemaRuntimeReaderTitle'
  | 'schemaRuntimeReaderDescription'
  | 'schemaRuntimeSurfaceCollapsePanelAriaLabel'
  | 'schemaRuntimeSurfaceExpandPanelAriaLabel'
  | 'schemaRuntimeSurfaceConfigureVaultLabel'
  | 'schemaRuntimeSurfaceResizePanelAriaLabel'
  | 'schemaRuntimeSurfaceResizePanelHeightAriaLabel'
  | 'schemaRuntimeSurfaceSaveToLabel'
  | 'schemaRuntimeTaskSuccessDescription'
  | 'schemaRuntimeTaskSuccessProgressAriaLabel'
  | 'schemaRuntimeTaskSuccessStatusDetail'
  | 'schemaRuntimeTaskSuccessTitle'
  | 'schemaRuntimeVideoCaptureScreenshotLabel'
  | 'schemaRuntimeVideoRemoveScreenshotLabel'
  | 'schemaRuntimeVideoTitle'
  | 'schemaRuntimeVideoDescription';

export const RUNTIME_SURFACE_FALLBACK_MESSAGES = {
  settingsTitle: 'Settings',
  infoDialogConfirm: 'Got it',
  learningUpdateDismissed:
    'You can reopen the tutorials from First-time setup on the Options page.',
  learningUpdateTitle: 'New hands-on tutorials',
  learningUpdateDescription:
    'Try clipping, reading and video lessons, then set up your own workflow.',
  learningUpdateStart: 'Explore the tutorials',
  learningUpdateDismiss: 'Dismiss',
  learningUpdateSaveError: 'Could not save your preference. Please try again.',
  sessionClippings: 'Clippings',
  sessionNotebook: 'Notebook',
  sessionPanelGuideTitle: 'Quick tip',
  sessionPanelGuideResize:
    'Drag the left edge to change the width, or the top edge to change the height.',
  sessionPanelGuideSettings: 'Click the icon at the top left to open settings in a new tab.',
  addToReaderButton: 'Add to reading session',
  clipSelection: 'Clip selection to Obsidian',
  clipSelectionVideo: 'Clip to video capture panel',
  commentPlaceholder: 'Write your thoughts, notes or comments here...',
  readerPanelTitle: 'Reading session active',
  readerPanelStatus: 'Select text to highlight and annotate',
  readerPanelFinish: 'Finish & export',
  readerPanelCancel: 'Cancel',
  readerPanelCounter: 'Collected {count} highlights',
  readerPanelCounterZero: 'Collected 0 highlights',
  readerHighlightEditPlaceholder: 'Edit the note here...',
  readerHighlightSaveLabel: 'Save note',
  readerHighlightDeleteLabel: 'Remove highlight',
  videoPanelTitle: 'Video capture mode',
  videoPanelStatus: 'Capture timestamps and quick notes',
  videoPanelAdd: 'Capture current timestamp',
  videoPanelFinish: 'Finish & export',
  videoPanelCancel: 'Cancel',
  videoPanelScreenshotCount: 'Screenshots {count}',
  videoPanelCounter: 'Saved {count} entries',
  videoPanelCounterZero: 'Saved 0 entries',
  videoCaptureEditPlaceholder: 'Add a note for this timestamp...',
  videoCaptureDeleteLabel: 'Remove capture',
  supportPromptTitle: 'Support Zendio',
  supportPromptLikeLabel: 'Thumbs up',
  supportPromptDislikeLabel: 'Thumbs down',
  contactModalCloseButton: 'Close',
  supportPromptDismiss: 'Click anywhere outside to close',
  supportPromptStatusFailure: 'Send failed',
  supportPromptStatusWarning: 'Saved, but classification fell back',
  supportPromptStatusSuccessWithVault: 'Successfully sent to {vault}',
  supportPromptStatusSuccess: 'Send succeeded',
  supportPromptKoFiTitle: 'Ko-fi',
  supportPromptKoFiDescription: 'Buy me a coffee',
  supportPromptAfdianTitle: 'WeChat Reward',
  supportPromptAfdianDescription: 'Scan the WeChat reward code to support the project.',
  supportPromptGithubTitle: 'GitHub',
  supportPromptGithubDescription: 'File feedback',
  schemaRuntimeAiSummaryBadge: 'AI Summary',
  schemaRuntimeClipperTitle: 'Clipper Dialog',
  schemaRuntimeClipperDescription: 'Dialog users see after selecting text on a webpage.',
  schemaRuntimeReaderTitle: 'Reader Mode',
  schemaRuntimeReaderDescription:
    'Floating reader panel with real highlight lists and inline note editing.',
  schemaRuntimeSurfaceCollapsePanelAriaLabel: 'Collapse panel',
  schemaRuntimeSurfaceExpandPanelAriaLabel: 'Expand panel',
  schemaRuntimeSurfaceConfigureVaultLabel: 'Configure vault',
  schemaRuntimeSurfaceResizePanelAriaLabel: 'Resize panel',
  schemaRuntimeSurfaceResizePanelHeightAriaLabel: 'Resize panel height',
  schemaRuntimeSurfaceSaveToLabel: 'Save to',
  schemaRuntimeTaskSuccessDescription: 'Success prompt shown after a save finishes.',
  schemaRuntimeTaskSuccessProgressAriaLabel: 'Send progress',
  schemaRuntimeTaskSuccessStatusDetail:
    'Content was saved using the current vault routing, and classification is complete.',
  schemaRuntimeTaskSuccessTitle: 'Task Success',
  schemaRuntimeVideoCaptureScreenshotLabel: 'Capture screenshot',
  schemaRuntimeVideoRemoveScreenshotLabel: 'Remove screenshot',
  schemaRuntimeVideoTitle: 'Video Mode',
  schemaRuntimeVideoDescription:
    'Video note panel built around timestamps, captured fragments, and comments.'
} satisfies Pick<Messages, RuntimeSurfaceFallbackMessageKey>;
