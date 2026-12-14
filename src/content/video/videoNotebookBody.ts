import { buildReaderHighlightsMarkdown } from '../reader/utils/markdownBuilder';
import type { VideoCapture, VideoTimestampCapture, VideoFragmentCapture } from './types';
import type { VideoSessionMessages } from './sessionMessages';

export function sortForExport(captures: VideoCapture[]) {
  return captures.sort((a, b) => {
    const aTime = typeof a.timeSec === 'number' ? a.timeSec : Number.MAX_SAFE_INTEGER;
    const bTime = typeof b.timeSec === 'number' ? b.timeSec : Number.MAX_SAFE_INTEGER;
    if (aTime === bTime) {
      return a.createdAt - b.createdAt;
    }
    return aTime - bTime;
  });
}

export function frameToken(id: string) {
  return (
    '![Screenshot](zendio-frame:' +
    encodeURIComponent(id).replaceAll('(', '%28').replaceAll(')', '%29') +
    ')'
  );
}

// A frame slot survives hiding a screenshot and identifies the same cached bytes on restore.
export function expandFrames(markdown: string, timestamps: VideoTimestampCapture[]) {
  const frames = new Map(timestamps.map((capture) => [frameToken(capture.id), capture]));
  const requested = new Set<VideoTimestampCapture>();
  const body = markdown.replace(
    /(\n\t)?(!\[Screenshot\]\(zendio-frame:[^)\n]*\))/gu,
    (_whole: string, indent: string | undefined, token: string) => {
      const capture = frames.get(token);
      if (!capture?.screenshotRequested) return '';
      requested.add(capture);
      const prefix = capture.notebookTimestampHidden ? '\n' : (indent ?? '');
      return prefix + '![Screenshot](aiob-attachment:' + (capture.screenshot?.id ?? '') + ')';
    }
  );
  return { body: body.trimEnd(), requestedScreenshotCaptures: [...requested] };
}

export function videoBody(
  sorted: VideoCapture[],
  messages: VideoSessionMessages,
  pageUrl: string,
  title: string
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
    visibleTimestamps.forEach((capture, index) => {
      const label = formatTime(capture.timeSec);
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
      if (bodyLines.length) {
        bodyLines.push('');
      }
      bodyLines.push(
        `## ${messages.fragmentSectionTitle ?? 'Captured fragments'}`,
        '',
        fragmentMarkdown.trim()
      );
    }
  }

  return bodyLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function buildFragmentsMarkdown(
  captures: VideoFragmentCapture[],
  pageUrl: string,
  pageTitle: string
): string {
  try {
    const { markdown } = buildReaderHighlightsMarkdown({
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
    const marker = '\n---\n\n';
    const markerIndex = markdown.indexOf(marker);
    if (markerIndex !== -1) {
      return markdown.slice(markerIndex + marker.length).trim();
    }
    const doubleNewline = markdown.indexOf('\n\n');
    if (doubleNewline !== -1) {
      return markdown.slice(doubleNewline + 2).trim();
    }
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
    body: videoBody(sorted, messages, state.canonicalUrl || state.videoUrl, state.videoTitle)
  };
}
