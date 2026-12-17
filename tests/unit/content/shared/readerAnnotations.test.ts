import type { NotebookDraft } from '@content/shared/panels/notebookDocument';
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

it.each(['a', 'b'])(
  'keeps the newly attached footnote with its original occurrence %s',
  async (id) => {
    const { notebookBody } = await import('@content/shared/panels/notebookDocument');
    const row = (s: string, n?: number) =>
      '- ==' + s + '==' + (n ? ' [^' + n + ']' : '') + '    [](https://example.org/#' + s + ')';
    const previous = [row('same'), row('same'), row('other', 1), '[^1]: edited'].join('\n\n');
    const body = 'A ==same==\nB ==same==\nC ==other==[^1]\n\n[^1]: edited';
    const next = [
      row('same', id === 'a' ? 1 : 0),
      row('same', id === 'b' ? 1 : 0),
      row('other', 2),
      '[^1]: new',
      '[^2]: edited'
    ].join('\n\n');
    const draft: NotebookDraft = {
      notebook: body,
      notebookBase: previous,
      notebookFootnotes: ['c'],
      notebookMeta: {
        reader: true,
        inlineMarks: [
          ['a', 2],
          ['b', body.indexOf('B ') + 2],
          ['c', body.indexOf('C ') + 2]
        ]
      }
    };
    const out = notebookBody(next, draft, [id, 'c'], ['a', 'b', 'c']);
    const target = id.toUpperCase();
    expect(out).toContain(target + ' ==same==[^1]');
    expect(out).not.toContain((id === 'a' ? 'B' : 'A') + ' ==same==[^1]');
    expect(out).toContain('C ==other==[^2]');
    expect(out).toContain('[^1]: new');
    expect(out).toContain('[^2]: edited');
  }
);

it('uses the final owned segment across adding, reordering, clearing and removing notes', async () => {
  const { prepareNotebook } = await import('@content/shared/panels/notebookDocument');
  const { notebookPayloadSchema } = await import('@shared/sessionDrafts/notebook');
  const own = 'Personal ==same==[^1]\n\n[^1]: manual\n\n~~~\n==same==[^2]\n~~~';
  const notebook = 'A ==part== and ==same==. B ==same==.\n\n' + own;
  const row = (n: number) =>
    '- ==same==' + (n ? ' [^' + n + ']' : '') + '    [](https://example.org/#same)';
  let draft = notebookPayloadSchema.parse({
    notebook,
    notebookBase: row(0) + '\n\n' + row(0),
    notebookMeta: {
      reader: true,
      inlineMarks: [
        ['a', 2],
        ['b', notebook.indexOf('B ') + 2],
        ['a', notebook.indexOf('==same==')]
      ]
    }
  });
  for (const ids of [['b', 'a'], ['a', 'b'], ['b'], [], ['a']]) {
    const highlightIds = ids[0] === 'b' ? ['b', 'a'] : ['a', 'b'];
    const body = [
      ...highlightIds.map((id) => row(ids.indexOf(id) + 1)),
      ...ids.map((id, i) => '[^' + (i + 1) + ']: note ' + id)
    ].join('\n\n');
    const view = prepareNotebook({ body, ids, highlightIds }, draft);
    const ref = (id: string) => (ids.includes(id) ? '[^' + (ids.indexOf(id) + 2) + ']' : '');
    expect(view.body).toContain(
      'A ==part== and ==same==' + ref('a') + '. B ==same==' + ref('b') + '.'
    );
    expect(view.body).toContain(own);
    for (const id of ids) expect(view.body).toContain(ref(id) + ': note ' + id);
    expect(view.body.match(/: note [ab]/gu) ?? []).toHaveLength(ids.length);
    draft = notebookPayloadSchema.parse(
      JSON.parse(
        JSON.stringify({
          notebook: view.body,
          notebookBase: view.source.body,
          notebookFootnotes: view.source.ids,
          notebookMeta: { reader: true, inlineMarks: view.source.inlineMarks }
        })
      )
    );
  }
});

it('keeps an independent clipping if its recorded opening no longer names a mark', async () => {
  const { notebookBody } = await import('@content/shared/panels/notebookDocument');
  const plain = '- ==same==    [](https://example.org/#origin)';
  const annotated = plain.replace('    ', ' [^1]    ');
  const original = 'A same. Personal ==same==.';
  const out = notebookBody(
    annotated + '\n\n[^1]: note',
    {
      notebook: original,
      notebookBase: plain,
      notebookMeta: { reader: true, inlineMarks: [['a', 2]] }
    },
    ['a'],
    ['a']
  );
  expect(out).toContain(original);
  expect(out).toContain(annotated);
  expect(out).toContain('[^1]: note');
});

it('maps a pasted identical mark after an inline definition without transferring the original ID', async () => {
  const { rebaseInlineMarks } = await import('@content/shared/panels/notebookInlineMarks');
  const original = '==Intro==[^1] and ==same==\n\n[^1]: first';
  const layout = readerAnnotations(original, original);
  const position = layout.text.indexOf('==same==');
  const at = layout.bodyOffset(layout.text, position, original);
  expect(at).toBe(original.indexOf('==same=='));
  if (at === undefined) throw Error('Expected article span');
  const insert = '==same== ';
  const after = layout.serialize(
    layout.text.slice(0, position) + insert + layout.text.slice(position)
  );
  expect(rebaseInlineMarks([['x', at]], original, after, at, at, insert)).toEqual([
    ['x', after.lastIndexOf('==same==')]
  ]);
  expect(
    rebaseInlineMarks([['x', at]], original, original.replace('same==', 'same'), at + 6, at + 8, '')
  ).toEqual([]);
});

it('retains an unchanged unique marked line at its original offset on full replacement', async () => {
  const { rebaseInlineMarks } = await import('@content/shared/panels/notebookInlineMarks');
  const line = '==First highlight==';
  const before = line + '\n\nArticle';
  const after = line + '\n\nMy citation[^1]\n\n[^1]: My book';
  const rewrite = (text: string) =>
    rebaseInlineMarks([['a', 0]], before, text, 0, before.length, text);
  expect(rewrite(after)).toEqual([['a', 0]]);
  expect(rewrite(after + '\n' + line)).toEqual([]);
  expect(rewrite('User meant ' + line)).toEqual([]);
});

it('restores and invalidates owned marks with the same undo and redo edit', async () => {
  const { readerProjection } = await import('@content/shared/panels/readerAnnotations');
  const notebook = 'Site A ==same== and Site B ==same==';
  const view = readerProjection(notebook, '', [
    ['a', 7],
    ['b', 27]
  ]);
  const checkpoint = view.checkpoint();
  const change = { before: notebook, from: 7, to: 15, value: 'edited' };
  const edited = 'Site A edited and Site B ==same==';
  expect(view.apply(edited, '', change).inlineMarks).toEqual([['b', 25]]);
  checkpoint();
  expect(
    view.apply(notebook, '', { before: edited, from: 7, to: 13, value: '==same==' }).inlineMarks
  ).toEqual([
    ['a', 7],
    ['b', 27]
  ]);
  expect(view.apply(edited, '', change).inlineMarks).toEqual([['b', 25]]);
});
