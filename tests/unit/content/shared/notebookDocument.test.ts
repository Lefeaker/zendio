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

it('renumbers a user-edited definition with its remaining highlight', () => {
  const notebookBase = '- ==A== [^1]\n\n- ==B== [^2]\n\n[^1]: first\n\n[^2]: second';
  const notebook = notebookBase.replace('second', 'edited');
  const actual = notebookBody('- ==B== [^1]\n\n[^1]: second', { notebookBase, notebook });
  expect(actual).toContain('- ==B== [^1]');
  expect(actual).toContain('[^1]: edited');
  expect(actual).not.toContain('[^2]');
});

it('never puts a replacement frame under a deleted edited timestamp', () => {
  const row = (id: string, time: number) =>
    '1. [0:0' + time + '](https://example.org?t=' + time + ') note\n\t' + frameToken(id);
  const notebookBase = row('a', 1);
  const next = row('b', 2);
  const merged = notebookBody(next, {
    notebookBase,
    notebook: notebookBase.replace('note', 'edited')
  });
  expect(merged).toContain(next);
  expect(merged).not.toContain('t=1');
  expect(merged).toContain('edited');
  const replacement: VideoTimestampCapture = {
    id: 'b',
    kind: 'timestamp',
    createdAt: 2,
    timeSec: 2,
    url: 'https://example.org?t=2',
    comment: 'note',
    screenshotRequested: true,
    screenshot: {
      id: 'shot-b',
      mimeType: 'image/jpeg',
      fileName: 'b.jpg',
      capturedAt: 2,
      dataUrl: 'data:image/jpeg;base64,AA=='
    }
  };
  const result = expandFrames(merged, [replacement]);
  expect(result.requestedScreenshotCaptures).toEqual([replacement]);
  expect(result.body).toContain(
    '[0:02](https://example.org?t=2) note\n\t![Screenshot](aiob-attachment:shot-b)'
  );
});

it('distinguishes identical highlights by persisted IDs for deletion and reorder', () => {
  const notebookBase = '- ==same== [^1]\n\n- ==same== [^2]\n\n[^1]: one\n\n[^2]: two';
  const note = {
    notebookBase,
    notebook: notebookBase.replace('two', 'edited'),
    notebookFootnotes: ['A', 'B']
  };
  const removed = notebookBody('- ==same== [^1]\n\n[^1]: two', note, ['B']);
  expect(removed.trim()).toContain('[^1]: edited');
  expect(removed).not.toMatch(/one|\[\^2\]/u);
  const moved = notebookBody(
    notebookBase.replace('one', 'two').replace('2]: two', '2]: one'),
    note,
    ['B', 'A']
  );
  expect(moved).toContain('[^1]: edited');
  expect(moved).toContain('[^2]: one');
});

it('does not duplicate a hidden timestamp comment alongside independent edits', () => {
  const base = '1. [0:02](https://example.org?t=2) note\n\t' + frameToken('a');
  const hidden = 'note\n\t' + frameToken('a');
  expect(notebookBody(hidden, { notebookBase: base, notebook: 'intro\n' + hidden })).toBe(
    'intro\n' + hidden
  );
});

it('preserves frame examples in code, escaped syntax and unknown references', () => {
  const token = frameToken('example');
  const text = ['~~~md', token, '~~~', '`' + token + '`', '\\' + token, frameToken('unknown')].join(
    '\n'
  );
  const capture: VideoTimestampCapture = {
    kind: 'timestamp',
    id: 'example',
    createdAt: 1,
    url: 'https://example.com',
    comment: '',
    timeSec: 2,
    screenshotRequested: true
  };
  expect(expandFrames(text, [capture])).toEqual({ body: text, requestedScreenshotCaptures: [] });
});

it('projects the edited timestamp without copying a fenced example into the list', async () => {
  const { projectComments } = await import('@content/shared/panels/notebookComments');
  const row = (value: string) =>
    '1. [0:02](https://example.org?t=2) ' + value + '\n\t' + frameToken('one');
  const changes: string[] = [];
  const text = [row('latest'), '~~~md', row('example'), '~~~'].join('\n');
  expect(projectComments(text, row('first'), [], (_, value) => changes.push(value), true)).toBe(
    row('latest')
  );
  expect(changes).toEqual(['latest']);
});

it('leaves an independently authored mark and its definition together when the list changes', () => {
  const note = '==Independent thought==[^1]\n\n[^1]: My citation';
  const draft = {
    notebook: note,
    notebookBase: '- ==First== [^1]\n\n[^1]: Old',
    notebookFootnotes: ['a']
  };
  expect(notebookBody('- ==First== [^1]\n\n[^1]: Corrected', draft, ['a'])).toBe(note);
});

it('renumbers generated clippings around personal labels without unbounded allocation', async () => {
  const { numberClippings } = await import('@content/shared/panels/notebookLabels');
  const manual = 'Text[^1][^3][^999999999]\n\n[^1]: One\n\n[^3]: Three\n\n~~~\n[^2]: Example\n~~~';
  const generated = '- ==A== [^1]\n\n- ==B== [^2]\n\n[^1]: alpha\n\n[^2]: beta';
  const aligned = numberClippings(generated, { notebook: manual, notebookBase: '' }, ['a', 'b']);
  expect(aligned.ids).toEqual(['', 'a', '', 'b']);
  expect(aligned.source).toBe('- ==A== [^2]\n\n- ==B== [^4]\n\n[^2]: alpha\n\n[^4]: beta');
  const edited = manual + '\n\n' + aligned.source;
  const draft = { notebook: edited, notebookBase: aligned.source, notebookFootnotes: aligned.ids };
  const merged = notebookBody('- ==B== [^1]\n\n[^1]: final', draft, ['b']);
  expect(merged).toContain(manual);
  expect(merged).toContain('==B== [^2]');
  expect(merged).toContain('[^2]: final');
  expect(merged).not.toMatch(/alpha|beta|\[\^4\]/u);
});

it('maps a hidden timestamp by its adjacent slot even with identical handwritten prose', () => {
  const slot = '\n\t' + frameToken('frame');
  const old = '## Video timestamps\n\nsame' + slot;
  const draft = { notebookBase: old, notebook: 'same\n\n' + old };
  expect(notebookBody('## Video timestamps\n\nlatest' + slot, draft)).toBe(
    'same\n\n## Video timestamps\n\nlatest' + slot
  );
});

it('does not append a duplicate clipping after clearing the only inline annotation', () => {
  const link = '    [](https://example.org/#a)';
  const draft = {
    notebookBase: '- ==One== [^1]' + link + '\n\n[^1]: Note',
    notebook: '==One==[^1]\n\nRevised\n\n[^1]: Note',
    notebookFootnotes: ['one']
  };
  expect(notebookBody('- ==One==' + link, draft, [])).toBe('==One==\n\nRevised');
});

it('keeps multiline timestamp comments attached to their own frame through replacement and deletion', async () => {
  const { projectComments } = await import('@content/shared/panels/notebookComments');
  const row = (id: string, value: string) =>
    '1. [0:02](https://example.org?t=2) ' + value + '\n\t' + frameToken(id);
  const old = 'first\nsecond\nthird';
  const edited = 'first\nsecond plus\nthird';
  const changes: string[][] = [];
  const base = row('one', old);
  const text = row('one', edited);
  const next = projectComments(text, base, [], (id, value) => changes.push([id, value]), true);
  expect(changes).toEqual([['one', edited]]);
  expect(next).toBe(text);
  const note = { notebook: 'My note\n\n' + text, notebookBase: next };
  expect(notebookBody(row('one', 'new'), note)).toBe('My note\n\n' + row('one', 'new'));
  expect(notebookBody('', note)).toBe('My note');
});

it('keeps numbered time links and quoted examples inside the correct video comment', async () => {
  const { projectComments } = await import('@content/shared/panels/notebookComments');
  const row = (i: number, id: string, comment: string) =>
    i + '. [0:02](https://example.org?t=2) ' + comment + '\n\t' + frameToken(id);
  const text = 'Keep this introduction\n1. [1:00](https://example.org/) Source\nLast';
  const first = row(1, 'a', text);
  const base = first + '\n\n' + row(2, 'b', text);
  const changes: string[][] = [];
  const updated = base.replace('Last\n\t' + frameToken('b'), 'Last line\n\t' + frameToken('b'));
  expect(projectComments(updated, base, [], (id, value) => changes.push([id, value]), true)).toBe(
    updated
  );
  expect(changes).toEqual([['b', text + ' line']]);
  const note = { notebook: 'Personal\n\n' + updated, notebookBase: updated };
  expect(notebookBody(first, note)).toBe('Personal\n\n' + first);
});

it('preserves consecutive blank lines within a video note without adding gaps between records', () => {
  const comment = 'One\n\n\nTwo\n\n\n\nThree';
  const first: VideoTimestampCapture = {
    kind: 'timestamp',
    id: 'a',
    timeSec: 2,
    createdAt: 0,
    url: 'https://example.org?t=2',
    comment
  };
  const captures = [first, { ...first, id: 'b', comment: 'Last' }];
  const body = videoBody(captures, DEFAULT_SESSION_MESSAGES, first.url, 'Observation');
  expect(expandFrames(body, captures).body).toContain(comment + '\n\n2. [0:02]');
});

it.each(['first', 'middle', 'last'])(
  'keeps the entire hidden timestamp when editing %s',
  async (part) => {
    const { projectComments } = await import('@content/shared/panels/notebookComments');
    const slot = '\n\t' + frameToken('x');
    const original = 'first\n\n1. [1:00](https://example.org/) source\nmiddle\nlast';
    const heading = '## Video timestamps\n\n';
    const visible = heading + '1. [0:00](https://example.org/t) ' + original + slot;
    const hidden = heading + original + slot;
    const changes: string[][] = [];
    const project = (text: string, base: string) =>
      projectComments(text, base, [], (id, value) => changes.push([id, value]), true);
    const base = project(hidden, visible);
    expect(base).toBe(hidden);
    expect(project(visible, base)).toBe(visible);
    const revised = original.replace(part, part + ' edited');
    const notebook = 'personal\n\n' + heading + revised + slot;
    const notebookBase = project(notebook, base);
    expect(changes).toEqual([['x', revised]]);
    expect(notebookBase).toBe(heading + revised + slot);
    expect(notebookBody(heading + 'replacement' + slot, { notebook, notebookBase })).toBe(
      'personal\n\n' + heading + 'replacement' + slot
    );
    expect(notebookBody('', { notebook, notebookBase })).toBe('personal');
  }
);

it('preserves a numbered link at the beginning of a hidden timestamp comment', async () => {
  const { projectComments } = await import('@content/shared/panels/notebookComments');
  const slot = '\n\t' + frameToken('x');
  const original = '1. [0:10](https://example.org/) source\nlast';
  const visible = '1. [0:00](https://example.org/t) ' + original + slot;
  const hidden = original + slot;
  const changes: string[] = [];
  const update = (_: string, text: string) => changes.push(text);
  expect(projectComments(hidden, visible, [], update, true)).toBe(hidden);
  expect(projectComments(visible, hidden, [], update, true, new Set(['x']))).toBe(visible);
  const edited = original + ' edited';
  expect(projectComments(edited + slot, hidden, [], update, true, new Set(['x']))).toBe(
    edited + slot
  );
  expect(changes).toEqual([edited]);
});

it('preserves a generated timestamp when appended text ends with the original comment', async () => {
  const { projectComments } = await import('@content/shared/panels/notebookComments');
  const h = '## 视频时间点\n\n1. [0:00](https://example.org/t) ';
  const slot = '\n\t' + frameToken('x');
  const before = h + '结论待定' + slot;
  const value = '结论待定复核\n结论待定';
  const changes: string[][] = [];
  projectComments(h + value + slot, before, [], (id, text) => changes.push([id, text]), true);
  expect(changes).toEqual([['x', value]]);
});

it.each([false, true])(
  'writes the same frame for grouped and split edits with a repeated suffix (hidden=%s)',
  async (hidden) => {
    const { projectComments } = await import('@content/shared/panels/notebookComments');
    const link = '2. [0:02](https://example.org?t=2) ';
    const header =
      '## Video\n\n1. [0:02](https://example.org?t=2) first\n\t' + frameToken('a') + '\n\n';
    const slot = '\n\t' + frameToken('b');
    const prefix = hidden ? '' : link;
    const authored = link + 'personal\n';
    const row = (text: string) => prefix + text + slot;
    const old = 'verdict';
    const inserted = ' + 😀\n\n' + old;
    for (const chunks of [[inserted], [' + 😀', '\n', '\n', old], Array.from(inserted)]) {
      let base = header + row(old);
      let notebook = header + authored + row(old);
      const updates = new Map<string, string>();
      for (const value of chunks) {
        const from = notebook.length - slot.length;
        const before = notebook;
        notebook = before.slice(0, from) + value + slot;
        base = projectComments(
          notebook,
          base,
          [],
          (id, v) => updates.set(id, v),
          true,
          new Set(hidden ? ['b'] : []),
          { before, from, to: from, value }
        );
      }
      expect([...updates]).toEqual([['b', old + inserted]]);
      expect(base).toBe(header + row(old + inserted));
      expect(notebookBody(header + row('replacement'), { notebook, notebookBase: base })).toBe(
        header + authored + row('replacement')
      );
    }
  }
);
