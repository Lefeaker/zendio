import { describe, expect, it } from 'vitest';
import { notebookBody, splitMarkdown } from '@content/shared/panels/notebookDocument';
import { expandFrames, frameToken, videoBody } from '@content/video/videoNotebookBody';
import { DEFAULT_SESSION_MESSAGES } from '@content/video/sessionMessages';
import type { VideoTimestampCapture } from '@content/video/types';

describe('inline notebook export', () => {
  it('preserves YAML and internal thematic breaks and does not restore intentionally removed text', () => {
    const prefix = '---\ntitle: Note\n---\n\n';
    const body = '# Intro\n\n---\n\nNext';
    expect(splitMarkdown(prefix + body)).toEqual({ prefix, body });
    expect(notebookBody(body, { notebookBase: body, notebook: '' })).toBe('');
    expect(notebookBody(body, { notebookBase: body, notebook: '## Revised' })).toBe('## Revised');
    expect(notebookBody(body, { notebook: 'old draft' })).toBe(body + '\n\nold draft');
  });
  it('keeps new clippings, edits and deletions when the list changes', () => {
    const base = 'first\n\nsecond\n\nthird';
    const draft = { notebookBase: base, notebook: 'my first\n\nthird' };
    expect(notebookBody(base + '\n\nfourth', draft)).toBe('my first\n\nthird\n\nfourth');
    expect(notebookBody('first\n\nsecond', draft)).toBe('my first');
    expect(notebookBody('first\n\nsecond\n\nlast', draft)).toBe('my first\n\nlast');
  });
  it('preserves edits and pairs repeated lines in source order when the list shrinks', () => {
    const draft = { notebookBase: 'item\nitem\nlast', notebook: 'item\nmy note\nitem\nlast' };
    expect(notebookBody('item\nlast', draft)).toBe('item\nmy note\n\nlast');
    expect(notebookBody('item\nitem\nlast\nnew', draft)).toBe('item\nmy note\nitem\nlast\n\nnew');
  });

  it('keeps the unselected timestamp when identical entries share a time and comment', () => {
    const link = '[0:02](https://example.org?t=2)';
    const first = '\n\t' + frameToken('a');
    const second = '\n\t' + frameToken('b');
    const base = '1. ' + link + ' note' + first + '\n\n2. ' + link + ' note' + second;
    const edited = 'note' + first + '\n\n2. ' + link + ' note' + second;
    expect(notebookBody(edited, { notebook: edited, notebookBase: base })).toBe(edited);
  });

  it('keeps a hidden screenshot slot inside the note and only exports referenced active frames', () => {
    const capture: VideoTimestampCapture = {
      id: 'one',
      kind: 'timestamp',
      createdAt: 1,
      timeSec: 42,
      url: 'https://example.org?t=42',
      comment: 'comment',
      screenshotRequested: true,
      screenshot: {
        id: 'shot',
        mimeType: 'image/jpeg',
        fileName: 'shot.jpg',
        capturedAt: 1,
        dataUrl: 'data:image/jpeg;base64,AA=='
      }
    };
    const original = videoBody([capture], DEFAULT_SESSION_MESSAGES, capture.url, 'Example');
    expect(original).toContain('[0:42](https://example.org?t=42) comment');
    const edited = 'Intro\n' + frameToken(capture.id) + '\nAfter';
    expect(expandFrames(edited, [capture])).toEqual({
      body: 'Intro\n![Screenshot](aiob-attachment:shot)\nAfter',
      requestedScreenshotCaptures: [capture]
    });
    expect(expandFrames('Removed', [capture]).requestedScreenshotCaptures).toEqual([]);
    expect(expandFrames(original, [{ ...capture, screenshotRequested: false }]).body).not.toContain(
      'Screenshot'
    );
  });
});
