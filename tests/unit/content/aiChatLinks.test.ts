/* @vitest-environment jsdom */
import { expect, it } from 'vitest';
import { createAIChatExtractor } from '@content/extractors/aiChatExtractor';
import { aiChatSnapshotSignature } from '@content/extractors/aiChatSnapshotSignature';
import { imageAdapterDocument } from '../../fixtures/ai-chat/imageAdapterSynthetic';

it('resolves Grok links against the requested page when the document has no HTTP base', async () => {
  const doc = document.implementation.createHTMLDocument('Grok relative links');
  doc.body.replaceChildren(
    imageAdapterDocument(
      'grok',
      '<p><a href="/help/formatting">Formatting</a> <a href="//docs.example/help">External</a> <a href="?page=2">Next</a> <a href="#heading">Jump</a> <a href="https://example.com/Exact%2f">Exact</a></p>'
    ).body.firstElementChild?.cloneNode(true) ?? doc.createElement('main')
  );
  const before = Array.from(doc.querySelectorAll('a'), (link) => link.getAttribute('href'));
  const result = await createAIChatExtractor().extract({
    document: doc,
    url: 'https://grok.com/c/relative'
  });

  expect(result.markdown).toContain('[Formatting](https://grok.com/help/formatting)');
  expect(result.markdown).toContain('[External](https://docs.example/help)');
  expect(result.markdown).toContain('[Next](https://grok.com/c/relative?page=2)');
  expect(result.markdown).toContain('[Jump](#heading)');
  expect(result.markdown).toContain('[Exact](https://example.com/Exact%2f)');
  expect(Array.from(doc.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual(
    before
  );
});

it('uses the original valid document base rather than the page path for a Claude note', async () => {
  const doc = imageAdapterDocument('claude', '<p><a href="../guide">Guide</a></p>');
  const base = doc.createElement('base');
  base.href = 'https://docs.example/reference/v1/';
  doc.head.append(base);
  const result = await createAIChatExtractor().extract({
    document: doc,
    url: 'https://claude.ai/chat/relative'
  });

  expect(result.markdown).toContain('[Guide](https://docs.example/reference/guide)');
  expect(doc.querySelector('a')?.getAttribute('href')).toBe('../guide');
});

it.each(['grok', 'deepseek'])(
  'watches effective %s destinations while ignoring discarded controls',
  (platform) => {
    const doc = document.implementation.createHTMLDocument('Citation destinations');
    doc.head.innerHTML = '<base href="https://docs.example/first/">';
    doc.body.innerHTML =
      '<p><a id="citation" href="guide">Citation</a></p><button><a id="control" href="/first">Control</a></button>';
    const baseline = aiChatSnapshotSignature(doc.body, platform);
    const link = doc.querySelector('#citation');
    const base = doc.querySelector('base');
    if (!link || !base) throw new Error('Missing citation fixture');

    doc.querySelector('#control')?.setAttribute('href', '/other');
    link.setAttribute('href', 'https://docs.example/first/guide');
    expect(aiChatSnapshotSignature(doc.body, platform)).toBe(baseline);
    link.setAttribute('href', 'guide');
    base.setAttribute('href', 'https://docs.example/other/');
    expect(aiChatSnapshotSignature(doc.body, platform)).not.toBe(baseline);
  }
);
