import type { ExportDestinationMetadata } from '@shared/exportDestination';
import type { ClipperExportIdentity } from '../utils/datetime';

export type ClipPromptAction = 'clip' | 'cancel' | 'reader' | 'video';

export interface ClipPromptRequest {
  selectedText: string;
  pagePayload?: import('@shared/types').ClipPayload;
  allowReaderMode: boolean;
  readerModeBehavior: 'start' | 'append';
  allowVideoMode?: boolean;
  initialComment?: string;
  initialDestination?: ExportDestinationMetadata;
}

export interface ClipPromptResponse {
  action: ClipPromptAction;
  comment: string;
  destination?: ExportDestinationMetadata;
  destinationSelectionIsExplicit?: boolean;
  exportIdentity?: ClipperExportIdentity;
}

export interface ClipPromptGateway {
  requestSelectionAction(request: ClipPromptRequest): Promise<ClipPromptResponse>;
}
