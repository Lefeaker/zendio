export interface ReaderHighlightRecord {
  anchor?: import('../sessionDraftTextResolver').TextAnchor | undefined;
  id: string;
  selectedHtml: string;
  selectedText: string;
  comment: string;
  fragmentUrl: string;
  wrapper: HTMLElement;
  wrapperSegments: HTMLElement[];
  footnoteIndex?: number;
  createdAt: number;
}
