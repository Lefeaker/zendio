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
