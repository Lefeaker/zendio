import { describe, expect, it } from 'vitest';
import { readerAnnotations } from '@content/shared/panels/readerAnnotations';

describe('reader annotations in the notebook', () => {
  it('pairs by reference, including multiline comments, without allocating empty rows', () => {
    const first = '- ==One== [^1]    [](https://example.com/#one)';
    const second = '- ==Two==    [](https://example.com/#two)';
    const third = '- ==Three== [^2]    [](https://example.com/#three)';
    const note1 = '[^1]: This is **important**\n    More detail';
    const note2 = '[^2]: Last note';
    const md = [first, second, third, note1, note2].join('\n\n');
    const view = readerAnnotations(md, md);
    expect(view.text).toBe([first + '\n' + note1, second, third + '\n' + note2].join('\n\n'));
    expect(view.serialize(view.text)).toBe(md);
    expect(view.serialize(view.text.replace('Last note', 'Updated'))).toBe(
      md.replace('Last note', 'Updated')
    );
  });

  it('keeps a full-article paragraph intact when two of its highlights have comments', () => {
    const body = 'Intro ==one==[^1] and ==two==[^2] end.\n\n[^1]: A\n\n[^2]: B';
    const view = readerAnnotations(body, body);
    expect(view.text).toBe('Intro ==one==[^1]\n[^1]: A\n and ==two==[^2]\n[^2]: B\n end.');
    expect(view.serialize(view.text)).toBe(body);
  });

  it('keeps code, user footnotes and a missing definition unchanged', () => {
    const generated = '- ==One== [^1]\n\n[^1]: A';
    const draft = '- ==One== [^1]\n\n==Personal==[^3]\n\n[^3]: Other\n\n~~~\n[^1]: Code\n~~~';
    const view = readerAnnotations(draft, generated);
    expect(view.text).toBe(draft);
    expect(view.serialize(draft)).toBe(draft);
  });
});

it('does not move unrelated footnotes or merge adjacent prose after a complete rewrite', () => {
  const original = 'Intro ==one==[^1] end.\n\n[^1]: A';
  const view = readerAnnotations(original, original);
  const own = 'Personal [^1]\n\n[^1]: book\n\nNext paragraph.';
  expect(view.serialize(own)).toBe(own);
});
it('pairs a referenced mark even after an unannotated mark on the same line', () => {
  const view = readerAnnotations(
    '==one== and ==two==[^1]\n\n[^1]: A',
    '- ==one==\n\n- ==two== [^1]\n\n[^1]: A'
  );
  expect(view.text).toBe('==one== and ==two==[^1]\n[^1]: A');
});

it.each([true, false])(
  'clears only the deleted inline highlight in edited articles (comment=%s)',
  async (comment) => {
    const { notebookBody } = await import('@content/shared/panels/notebookDocument');
    const entry = (mark: string, n: number) =>
      '- ==' +
      mark +
      '==' +
      (n ? ' [^' + n + ']' : '') +
      '    [](https://example.org/#' +
      mark +
      ')';
    const n = comment ? 2 : 1;
    const suffix = '\n\n[^' + n + ']: updated';
    const base =
      entry('Alpha', comment ? 1 : 0) +
      '\n\n' +
      entry('Beta', n) +
      (comment ? '\n\n[^1]: first' : '') +
      suffix;
    const notebook =
      'Body ==Alpha==' +
      (comment ? '[^1]' : '') +
      '; also ==Beta==[^' +
      n +
      '].\n\nMy ==own== note.\n\n~~~\n==Alpha==\n~~~' +
      (comment ? '\n\n[^1]: first' : '') +
      suffix;
    const result = notebookBody(
      entry('Beta', 1) + '\n\n[^1]: updated',
      {
        notebook,
        notebookBase: base,
        notebookFootnotes: comment ? ['A', 'B'] : ['B'],
        notebookMeta: { reader: true }
      },
      ['B']
    );
    expect(result).toContain('Body Alpha; also ==Beta==[^1].');
    expect(result).toContain('My ==own== note.\n\n~~~\n==Alpha==\n~~~');
    expect(result).toContain('[^1]: updated');
    expect(result).not.toContain('first');
  }
);

it('matches equal inline quotes by ID without removing code or a remaining mark', async () => {
  const { notebookBody } = await import('@content/shared/panels/notebookDocument');
  const a = '- ==same== [^1]    [](https://example.org/#same)';
  const base = a + '\n\n' + a.replace('[^1]', '[^2]') + '\n\n[^1]: first\n\n[^2]: second';
  const note = 'First ==same==[^1], next ==same==[^2].\n\n[^1]: first\n\n[^2]: second';
  const result = notebookBody(
    a + '\n\n[^1]: second',
    {
      notebook: note,
      notebookBase: base,
      notebookFootnotes: ['a', 'b'],
      notebookMeta: { reader: true }
    },
    ['b']
  );
  expect(result).toContain('First same, next ==same==[^1].');
  expect(result).toContain('[^1]: second');
  expect(
    notebookBody(
      '',
      {
        notebook: '\x60==code==\x60 then ==code==',
        notebookBase: '- ==code==    [](https://example.org/#code)',
        notebookMeta: { reader: true }
      },
      []
    )
  ).toBe('\x60==code==\x60 then code');
});

it.each(['a', 'b'])(
  'deletes only the owned unannotated occurrence %s across reload',
  async (removed) => {
    const { notebookBody } = await import('@content/shared/panels/notebookDocument');
    const { notebookPayloadSchema } = await import('@shared/sessionDrafts/notebook');
    const row = '- ==same==    [](https://example.org/#same)';
    const notebook = 'Personal ==same==\nA ==same==\nB ==same==\nPersonal ==same==';
    const draft = notebookPayloadSchema.parse({
      notebook,
      notebookBase: row + '\n\n' + row,
      notebookMeta: {
        reader: true,
        inlineMarks: [
          ['b', notebook.indexOf('B ') + 2],
          ['a', notebook.indexOf('A ') + 2]
        ]
      }
    });
    const result = notebookBody(row, draft, [], [removed === 'a' ? 'b' : 'a']);
    expect(result).toBe(
      notebook.replace(removed.toUpperCase() + ' ==same==', removed.toUpperCase() + ' same')
    );
  }
);

it('keeps the surviving inline identity after deleting a comment, renumbering and editing again', async () => {
  const { prepareNotebook, notebookBody } = await import('@content/shared/panels/notebookDocument');
  const { rebaseInlineMarks } = await import('@content/shared/panels/notebookInlineMarks');
  const row = (n: number) => '- ==same== [^' + n + ']    [](https://example.org/#same)';
  const body = 'A ==same==[^1] and B ==same==[^2].';
  const notebook = body + '\n\n[^1]: old\n\n[^2]: keep';
  const view = prepareNotebook(
    { body: row(1) + '\n\n[^1]: keep', ids: ['b'], highlightIds: ['b'] },
    {
      notebook,
      notebookBase: row(1) + '\n\n' + row(2) + '\n\n[^1]: old\n\n[^2]: keep',
      notebookFootnotes: ['a', 'b'],
      notebookMeta: {
        reader: true,
        inlineMarks: [
          ['a', 2],
          ['b', body.indexOf('B ') + 2]
        ]
      }
    }
  );
  expect(view.body.trim()).toBe('A same and B ==same==[^1].\n\n\n\n[^1]: keep');
  const insert = 'Personal ==same==\n';
  const after = insert + view.body;
  const marks = rebaseInlineMarks(view.source.inlineMarks ?? [], view.body, after, 0, 0, insert);
  const removed = notebookBody(
    '',
    {
      notebook: after,
      notebookBase: view.source.body,
      notebookFootnotes: ['b'],
      notebookMeta: { reader: true, inlineMarks: marks }
    },
    [],
    []
  );
  expect(removed).toBe(insert + 'A same and B same.');
});

it('does not guess which identical legacy mark is handwritten without ownership data', async () => {
  const { notebookBody } = await import('@content/shared/panels/notebookDocument');
  const notebook = 'Personal ==same==\nArticle ==same==';
  expect(
    notebookBody(
      '',
      {
        notebook,
        notebookBase: '- ==same==    [](https://example.org/#same)',
        notebookMeta: { reader: true }
      },
      [],
      []
    )
  ).toBe(notebook);
});
