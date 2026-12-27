import { sortByPartAndTime, timestampParts } from './platforms/bilibiliParts';
import { frameToken, replaceFrameSlots } from '../shared/panels/notebookFrames';
import { notebookBody, type NotebookDraft } from '../shared/panels/notebookDocument';
export { frameToken };
import { readerClipBody } from '../reader/utils/markdownBuilder';
import type { VideoCapture, VideoTimestampCapture, VideoFragmentCapture } from './types';
import type { VideoSessionMessages } from './sessionMessages';

export const sortForExport = sortByPartAndTime;

export function planVideoNotebook(
  sorted: VideoCapture[],
  messages: VideoSessionMessages,
  url: string,
  title: string,
  note: NotebookDraft & { currentPart?: number | undefined }
) {
  const ids = sorted.filter((c) => c.kind === 'fragment').map((c) => c.id);
  const source = videoBody(sorted, messages, url, title, note.currentPart);
  return expandFrames(
    notebookBody(source, note, ids),
    sorted.filter((c) => c.kind === 'timestamp')
  );
}

// A frame slot survives hiding a screenshot and identifies the same cached bytes on restore.
export function expandFrames(markdown: string, timestamps: VideoTimestampCapture[]) {
  const frames = new Map(timestamps.map((capture) => [frameToken(capture.id), capture]));
  const requested = new Set<VideoTimestampCapture>();
  const body = replaceFrameSlots(markdown, (token, indent) => {
    const capture = frames.get(token);
    if (!capture) return undefined;
    if (!capture.screenshotRequested) return '';
    requested.add(capture);
    const prefix = capture.notebookTimestampHidden ? '\n' : indent;
    return prefix + '![Screenshot](aiob-attachment:' + (capture.screenshot?.id ?? '') + ')';
  });
  return { body: body.trimEnd(), requestedScreenshotCaptures: [...requested] };
}

export function videoBody(
  sorted: VideoCapture[],
  messages: VideoSessionMessages,
  pageUrl: string,
  title: string,
  currentPart?: number
) {
  const timestampCaptures = sorted.filter((c) => c.kind === 'timestamp');
  const fragmentCaptures = sorted.filter((c) => c.kind === 'fragment');
  const bodyLines: string[] = [];

  const visibleTimestamps = timestampCaptures.filter(
    (capture) =>
      !capture.notebookTimestampHidden ||
      capture.comment ||
      capture.screenshotRequested ||
      capture.screenshot ||
      capture.screenshotRef
  );
  if (visibleTimestamps.length) {
    bodyLines.push(`## ${messages.timestampSectionTitle ?? 'Video timestamps'}`, '');
    const parts = timestampParts(visibleTimestamps, currentPart);
    visibleTimestamps.forEach((capture, index) => {
      const part = parts[index];
      const label =
        (part === 0 ? 'P? ' : part ? 'P' + part + ' ' : '') + formatTime(capture.timeSec);
      const comment = capture.comment ? ` ${capture.comment}` : '';
      if (!capture.notebookTimestampHidden)
        bodyLines.push(`${index + 1}. [${label}](${capture.url})${comment}`);
      else if (capture.comment) bodyLines.push(capture.comment);
      bodyLines.push('\t' + frameToken(capture.id));
      bodyLines.push('');
    });
  }

  if (fragmentCaptures.length) {
    const fragmentMarkdown = buildFragmentsMarkdown(fragmentCaptures, pageUrl, title);
    if (fragmentMarkdown) {
      bodyLines.push(
        `## ${messages.fragmentSectionTitle ?? 'Captured fragments'}`,
        '',
        fragmentMarkdown.trim()
      );
    }
  }

  // Section separators are generated above. Blank lines inside comments belong to the user.
  return bodyLines.join('\n').trim();
}
function buildFragmentsMarkdown(
  captures: VideoFragmentCapture[],
  pageUrl: string,
  pageTitle: string
): string {
  try {
    const markdown = readerClipBody({
      pageTitle,
      pageUrl,
      highlights: captures.map((capture, index) => ({
        selectedHtml: capture.selectedHtml,
        selectedText: capture.selectedText,
        comment: capture.comment,
        fragmentUrl: capture.fragmentUrl,
        footnoteIndex: index + 1
      }))
    });
    return markdown.trim();
  } catch {
    return captures
      .map((capture) => {
        const label = buildFragmentLabel(capture.selectedText);
        const commentPart = capture.comment ? `\n  - ${capture.comment}` : '';
        return `- ${label}${commentPart}`;
      })
      .join('\n');
  }
}

function buildFragmentLabel(text: string, limit = 80): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '[empty]';
  }
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, limit - 3)}...`;
}

function formatTime(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const paddedSeconds = seconds.toString().padStart(2, '0');
  return `${minutes}:${paddedSeconds}`;
}

export function videoNotebookSource(
  state: import('./sessionState').VideoSessionState,
  messages: VideoSessionMessages
) {
  const captures = state.captures.map((c) => ({
    ...c,
    comment: state.commentDrafts[c.id] ?? c.comment
  }));
  const sorted = sortForExport(captures);
  return {
    ids: sorted.filter((c) => c.kind === 'fragment').map((c) => c.id),
    body: videoBody(
      sorted,
      messages,
      state.canonicalUrl || state.videoUrl,
      state.videoTitle,
      state.currentPart
    )
  };
}
