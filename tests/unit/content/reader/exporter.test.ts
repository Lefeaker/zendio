/* @vitest-environment jsdom */

import { describe, expect, it, vi } from 'vitest';
import { ReaderSessionExporter } from '@content/reader/services/exporter';
import type { ReaderHighlightRecord } from '@content/reader/services/highlightManager';

function createHighlight(id: string, comment: string): ReaderHighlightRecord {
  const wrapper = document.createElement('mark');
  wrapper.dataset.readerHighlightId = id;
  return {
    id,
    selectedHtml: `<p>${id}</p>`,
    selectedText: id,
    comment,
    fragmentUrl: `https://example.com/#${id}`,
    wrapper,
    wrapperSegments: [wrapper],
    createdAt: Date.now()
  };
}

describe('ReaderSessionExporter', () => {
  it('assigns sequential footnotes only to commented highlights', () => {
    const buildHighlightsMarkdown = vi.fn();
    const exporter = new ReaderSessionExporter({
      buildHighlightsMarkdown,
      buildFullMarkdown: vi.fn()
    });
    const assignFootnote = vi.fn();
    const reconstructText = vi.fn(
      (highlight: ReaderHighlightRecord) => `${highlight.selectedText}-rebuilt`
    );
    const manager = { assignFootnote, reconstructText } as never;

    const prepared = exporter.prepareHighlights(
      [
        createHighlight('a', ' note one '),
        createHighlight('b', '   '),
        createHighlight('c', 'note three')
      ],
      manager
    );

    expect(assignFootnote).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'a' }),
      'note one',
      1
    );
    expect(assignFootnote).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'b' }),
      '',
      undefined
    );
    expect(assignFootnote).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ id: 'c' }),
      'note three',
      2
    );
    expect(prepared).toEqual([
      expect.objectContaining({ id: 'a', selectedText: 'a-rebuilt', footnoteIndex: 1 }),
      expect.objectContaining({ id: 'b', selectedText: 'b-rebuilt' }),
      expect.objectContaining({ id: 'c', selectedText: 'c-rebuilt', footnoteIndex: 2 })
    ]);
  });

  it('builds full markdown only when document clone is provided', async () => {
    const buildFullMarkdown = vi.fn(() => ({ markdown: '# full' }));
    const buildHighlightsMarkdown = vi.fn(() => ({ markdown: '# highlights' }));
    const exporter = new ReaderSessionExporter({ buildHighlightsMarkdown, buildFullMarkdown });

    await expect(
      exporter.buildMarkdown({
        mode: 'full',
        pageTitle: 'Page',
        pageUrl: 'https://example.com',
        highlights: []
      })
    ).rejects.toThrow(/documentClone is required/);

    const clone = new DOMParser().parseFromString(
      '<html><body><p>Hello</p></body></html>',
      'text/html'
    );
    const full = await exporter.buildMarkdown({
      mode: 'full',
      pageTitle: 'Page',
      pageUrl: 'https://example.com',
      highlights: [],
      documentClone: clone
    });
    const highlights = await exporter.buildMarkdown({
      mode: 'highlights',
      pageTitle: 'Page',
      pageUrl: 'https://example.com',
      highlights: []
    });

    expect(full).toEqual({ markdown: '# full' });
    expect(highlights).toEqual({ markdown: '# highlights' });
  });

  it('applies tokens by unwrapping highlight segments and adding comment metadata', () => {
    const exporter = new ReaderSessionExporter({
      buildHighlightsMarkdown: vi.fn(),
      buildFullMarkdown: vi.fn()
    });
    const clone = new DOMParser().parseFromString(
      '<html><body><p><mark class="aiob-reader-highlight" data-reader-highlight-id="hl-1">Alpha</mark><span><mark class="aiob-reader-highlight" data-reader-highlight-id="hl-1">Beta</mark></span></p></body></html>',
      'text/html'
    );

    exporter.applyTokens(clone, [
      {
        id: 'hl-1',
        selectedHtml: '<p>Alpha Beta</p>',
        selectedText: 'Alpha Beta',
        comment: 'note',
        fragmentUrl: 'https://example.com/#frag',
        footnoteIndex: 3
      }
    ]);

    const bodyText = clone.body.textContent ?? '';
    expect(bodyText).toContain('[[AIIOB_HL:hl-1:S]]');
    expect(bodyText).toContain('[[AIIOB_HL:hl-1:E:3]]');
    expect(clone.body.innerHTML).not.toContain('<mark');
  });
});

it('recovers a redrawn article on the clone and keeps unlocated quotes separate from the article', async () => {
  const { selectionAnchor } = await import('@content/reader/sessionDraftTextResolver');
  const { buildReaderFullMarkdown } = await import('@content/reader/utils/markdownBuilder');
  document.body.innerHTML =
    '<article><h2>Observations</h2><p>First observation during spring.</p></article>';
  const anchor = selectionAnchor(document.querySelectorAll('p').item(0), 'First observation');
  const highlights = [
    {
      ...createHighlight('note', 'comment'),
      selectedText: 'First observation',
      anchor,
      footnoteIndex: 1
    }
  ];
  const exporter = new ReaderSessionExporter({});
  const render = () => {
    const documentClone = new DOMParser().parseFromString(
      document.documentElement.outerHTML,
      'text/html'
    );
    exporter.applyTokens(documentClone, highlights);
    return buildReaderFullMarkdown({
      pageTitle: 'Page',
      pageUrl: 'https://example.org',
      highlights,
      documentClone
    }).markdown;
  };
  expect(render()).toContain('==First observation==[^1] during spring.');
  expect(document.querySelector('mark')).toBeNull();
  document.body.innerHTML = '<article><p>Updated report.</p></article>';
  const result = render();
  expect(result).toContain('Updated report.');
  expect(result).toMatch(/- ==First observation==\s*\[\^1\]/u);
  expect(result.match(/\[\^1\]/gu)).toHaveLength(2);
});

it('keeps cross-paragraph tokens, restored marks, footnotes and article images in order', async () => {
  const { selectionAnchor } = await import('@content/reader/sessionDraftTextResolver');
  const { buildReaderFullMarkdown } = await import('@content/reader/utils/markdownBuilder');
  const mark = (text: string) =>
    '<mark class="aiob-reader-highlight" data-reader-highlight-id="a">' + text + '</mark>';
  const documentClone = new DOMParser().parseFromString(
    '<article><p>Begin ' +
      mark('Alpha') +
      '</p><p>' +
      mark('Beta') +
      ' end.</p>' +
      '<img src="https://example.org/image.png" alt="Graph">' +
      '<p data-reader-highlight-id="b">Gamma in the redrawn article.</p></article>',
    'text/html'
  );
  const restored = documentClone.querySelectorAll('p').item(2);
  const highlights = [
    {
      ...createHighlight('a', 'First note'),
      selectedText: 'Alpha Beta',
      footnoteIndex: 1
    },
    {
      ...createHighlight('b', 'Second note'),
      selectedText: 'Gamma',
      anchor: selectionAnchor(restored, 'Gamma'),
      footnoteIndex: 2
    }
  ];
  const exporter = new ReaderSessionExporter({});
  exporter.applyTokens(documentClone, highlights);
  expect(documentClone.body.innerHTML).toBe(
    '<article><p>Begin [[AIIOB_HL:a:S]]Alpha</p><p>Beta[[AIIOB_HL:a:E:1]] end.</p>' +
      '<img src="https://example.org/image.png" alt="Graph">' +
      '<p data-reader-highlight-id="b" data-reader-footnote="2" data-reader-comment="Second note">' +
      '[[AIIOB_HL:b:S]]Gamma[[AIIOB_HL:b:E:2]] in the redrawn article.</p></article>'
  );
  const result = buildReaderFullMarkdown({
    pageTitle: 'Page',
    pageUrl: 'https://example.org',
    highlights,
    documentClone
  });
  expect(result.markdown.split('---\n\n').at(-1)).toBe(
    [
      'Begin ==Alpha',
      'Beta==[^1] end.',
      '![Graph](https://example.org/image.png)',
      '==Gamma==[^2] in the redrawn article.',
      '[^1]: First note',
      '[^2]: Second note'
    ].join('\n\n')
  );
});

it('ignores a mark unwrapped during an earlier token pass and scans by phase', () => {
  const mark = (id: string, text: string) =>
    '<mark class="aiob-reader-highlight" data-reader-highlight-id="' + id + '">' + text + '</mark>';
  const clone = new DOMParser().parseFromString(
    '<p>' + mark('a', 'A') + mark('b', 'B') + mark('a', 'C') + '</p>' + mark('b', 'D'),
    'text/html'
  );
  const scan = vi.spyOn(clone, 'querySelectorAll');
  new ReaderSessionExporter({}).applyTokens(clone, [
    createHighlight('a', ''),
    createHighlight('b', '')
  ]);
  expect(clone.body.innerHTML).toBe(
    '<p>[[AIIOB_HL:a:S]]ABC[[AIIOB_HL:a:E]]</p>[[AIIOB_HL:b:S]]D[[AIIOB_HL:b:E]]'
  );
  expect(scan.mock.calls.length).toBeLessThanOrEqual(2);
});
