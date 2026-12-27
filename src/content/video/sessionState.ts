import { BilibiliPlayback } from './platforms/bilibiliPlayback';
import { sortByPartAndTime } from './platforms/bilibiliParts';
import type { FeatureTimer } from '../../shared/analytics';
import type { ReaderHighlightTheme } from '../../shared/types/options';
import type { FragmentClipperOptions } from '../../shared/types/options';
import { detectVideoIdentity, type VideoPlatform } from './utils';
import type { VideoCapture, VideoFragmentCapture, VideoTimestampCapture } from './types';
import type { VideoPlatformAdapter } from './platforms';
import type { VideoHintContext } from './videoHintManager';
import type { VideoClipData } from '../../shared/repositories/IVideoRepository';
import type {
  SessionExportAttempt,
  SessionExportRecoveryAction
} from '../../shared/sessionDrafts/exportAttempt';

export class VideoSessionState {
  flushNotebook: (() => Promise<boolean>) | undefined;
  notebookMeta: import('@shared/sessionDrafts/notebook').NotebookMeta | undefined;
  notebookFootnotes: string[] | undefined;
  notebook = '';
  notebookBase: string | undefined;
  captures: VideoCapture[] = [];
  commentDrafts: Record<string, string> = {};
  videoElement: HTMLVideoElement | null = null;
  readonly playback = new BilibiliPlayback();
  otherTab = false;
  switchingVideo = false;
  get captureVideo(): HTMLVideoElement | null {
    if (this.switchingVideo) return null;
    const video = this.videoElement;
    if (this.platform !== 'bilibili' || !video) return video;
    if (video.ownerDocument.location?.href !== this.videoUrl) return null;
    return this.playback.accepts(video) ? video : null;
  }
  currentPart: number | undefined;
  storageKey: string | null = null;
  videoTitle = '';
  videoUrl = '';
  platform: VideoPlatform = 'unknown';
  videoId: string | null = null;
  canonicalUrl = '';
  exporting = false;
  ending = false;
  disconnected = false;
  exportDispatched = false;
  exportAttempt: SessionExportAttempt | undefined;
  frozenExportPayload: VideoClipData | undefined;
  exportRecoveryAction: SessionExportRecoveryAction | undefined;
  saving = false;
  stopOptionsWatcher: (() => void) | null = null;
  stopLanguageWatcher: (() => void) | null = null;
  suppressSelectionCapture = false;
  platformAdapter: VideoPlatformAdapter | null = null;
  fragmentConfig: FragmentClipperOptions | null = null;
  highlightTheme: ReaderHighlightTheme;
  analyticsTimer: FeatureTimer | null = null;

  constructor(defaultHighlightTheme: ReaderHighlightTheme) {
    this.highlightTheme = defaultHighlightTheme;
  }
}

// A handoff saves the previous video while the document already shows
// another one. Check the draft owner, not the live browser location. Older
// captures without a recognized video URL remain readable.
export function ownsVideoCaptures(
  state: Pick<VideoSessionState, 'videoUrl' | 'captures' | 'canonicalUrl'>,
  pageUrl = state.videoUrl
) {
  const owner =
    detectVideoIdentity(pageUrl).storageKey ?? detectVideoIdentity(state.videoUrl).storageKey;
  if (!owner) return true;
  const belongs = (url: string) => {
    const key = detectVideoIdentity(url).storageKey;
    return !key || key === owner;
  };
  return (
    belongs(state.videoUrl) &&
    belongs(state.canonicalUrl) &&
    state.captures.every((c) => belongs(c.kind === 'timestamp' ? c.url : c.fragmentUrl))
  );
}

export interface VideoPanelCaptureGroups {
  timestamps: VideoTimestampCapture[];
  fragments: VideoFragmentCapture[];
}

export function buildVideoHintContext(
  state: Pick<VideoSessionState, 'videoElement' | 'captures'>
): VideoHintContext {
  return {
    videoAvailable: Boolean(state.videoElement),
    hasCaptures: state.captures.length > 0
  };
}

export function replaceVideoCaptures(
  state: VideoSessionState,
  captures: VideoCapture[]
): VideoCapture[] {
  state.captures = [...captures];
  return state.captures;
}

export function partitionVideoPanelCaptures(
  captures: VideoCapture[],
  getFragmentElement: (capture: VideoFragmentCapture) => HTMLElement | null
): VideoPanelCaptureGroups {
  const timestamps = sortByPartAndTime(
    captures.filter((capture): capture is VideoTimestampCapture => capture.kind === 'timestamp')
  );

  const fragments = sortFragmentsByDocumentOrder(
    captures.filter((capture): capture is VideoFragmentCapture => capture.kind === 'fragment'),
    getFragmentElement
  );

  return { timestamps, fragments };
}

export function sortFragmentsByDocumentOrder(
  captures: VideoFragmentCapture[],
  getFragmentElement: (capture: VideoFragmentCapture) => HTMLElement | null
): VideoFragmentCapture[] {
  return [...captures].sort((a, b) => {
    const aNode = getFragmentElement(a);
    const bNode = getFragmentElement(b);

    if (aNode && bNode) {
      if (aNode === bNode) {
        return 0;
      }
      const position = aNode.compareDocumentPosition(bNode);
      if (position & Node.DOCUMENT_POSITION_DISCONNECTED) {
        const shadowInclusiveOrder = compareShadowInclusiveDocumentOrder(aNode, bNode);
        return shadowInclusiveOrder || compareFragmentCreationOrder(a, b);
      }
      if (position & Node.DOCUMENT_POSITION_PRECEDING) {
        return 1;
      }
      if (position & Node.DOCUMENT_POSITION_FOLLOWING) {
        return -1;
      }
      return 0;
    }

    if (aNode) {
      return -1;
    }
    if (bNode) {
      return 1;
    }

    return compareFragmentCreationOrder(a, b);
  });
}

function compareShadowInclusiveDocumentOrder(a: Node, b: Node): number {
  const aPath = buildShadowInclusivePath(a);
  const bPath = buildShadowInclusivePath(b);
  let index = 0;
  while (aPath[index] && aPath[index] === bPath[index]) index += 1;
  if (index === 0) return 0;
  if (index === aPath.length) return -1;
  if (index === bPath.length) return 1;

  const parent = aPath[index - 1];
  const aBranch = aPath[index];
  const bBranch = bPath[index];
  if (!parent || !aBranch || !bBranch) return 0;
  const children = Array.from(parent.childNodes);
  const aIndex = children.findIndex((child) => child === aBranch);
  const bIndex = children.findIndex((child) => child === bBranch);
  return aIndex >= 0 && bIndex >= 0 ? aIndex - bIndex : 0;
}

function buildShadowInclusivePath(node: Node): Node[] {
  const path: Node[] = [];
  let current: Node | null = node;
  while (current) {
    path.push(current);
    current = current.parentNode ?? (current instanceof ShadowRoot ? current.host : null);
  }
  return path.reverse();
}

function compareFragmentCreationOrder(a: VideoFragmentCapture, b: VideoFragmentCapture): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}
