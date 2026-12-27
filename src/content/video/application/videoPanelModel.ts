import type { VideoScreenshotState } from '../types';
export type { VideoScreenshotState } from '../types';

export type VideoAddCaptureSource = 'button' | 'note-input';

export interface VideoPanelCallbacks {
  notebook?: import('@content/shared/panels/sessionNotebook').NotebookModel;
  onAddCapture: (source?: VideoAddCaptureSource) => void | Promise<string | void>;
  onFinish: () => void | Promise<void>;
  onCancel: (source?: 'button') => void;
  onSelectDestination?: (id: string) => void | Promise<void>;
  onDeleteCapture: (id: string) => void;
  onSubmitCaptureEdit: (id: string, comment: string) => void | Promise<void>;
  onToggleScreenshot: (id: string) => void | Promise<void>;
  onFocusCapture: (id: string) => void;
  onCaptureEditorFocus?: (id: string) => void;
  onCaptureEditorBlur?: (id: string, scope: 'inside-panel' | 'outside-panel') => void;
  onCaptureEditorCancel?: (id: string) => void;
  onCommentDraftChange?: (drafts: Record<string, string>) => void;
}

export interface VideoPanelCapture {
  id: string;
  index: number;
  kind: 'timestamp' | 'fragment';
  part?: number;
  screenshotRequiresPart?: number | '?';
  timeLabel?: string;
  timeSeconds?: number;
  fragmentLabel?: string;
  fragmentUrl?: string;
  shareUrl?: string;
  hasScreenshot?: boolean;
  screenshotState?: VideoScreenshotState;
  comment: string;
  commentPreview: string;
  selectionPreview?: string;
}

export interface VideoPanelTexts {
  title: string;
  status: string;
  counter: string;
  counterZero: string;
  add: string;
  finish: string;
  cancel: string;
  hint: string;
  captureEditLabel: string;
  captureDeleteLabel: string;
  captureNoComment: string;
  captureSaveLabel: string;
  captureCancelLabel: string;
  captureEditPlaceholder: string;
  fragmentEditPlaceholder?: string;
  captureFocusLabel: string;
}
