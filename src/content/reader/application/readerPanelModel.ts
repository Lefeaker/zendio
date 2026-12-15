export interface ReaderPanelCallbacks {
  notebook?: import('@content/shared/panels/sessionNotebook').NotebookModel;
  onFinish: () => void | Promise<void>;
  onCancel: (source?: 'button') => void;
  onSelectDestination?: (id: string) => void | Promise<void>;
  onDeleteHighlight: (id: string) => void | Promise<void>;
  onSubmitHighlightEdit: (id: string, comment: string) => void | Promise<void>;
  onFocusHighlight: (id: string) => void;
}

export interface ReaderPanelHighlight {
  id: string;
  excerpt: string;
  comment: string;
  fullText: string;
  commentPreview: string;
  index: number;
  timestamp: number;
}

export interface ReaderPanelTexts {
  title: string;
  status: string;
  counter: string;
  counterZero: string;
  finish: string;
  cancel: string;
  hint: string;
  highlightEditLabel: string;
  highlightDeleteLabel: string;
  highlightNoComment: string;
  highlightSaveLabel: string;
  highlightCancelLabel: string;
  highlightEditPlaceholder: string;
  highlightFocusLabel: string;
}
