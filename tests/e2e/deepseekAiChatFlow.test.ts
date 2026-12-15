import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

import { mergeOptions } from '../../src/shared/config/optionsMerger';
import { selectVaultForClip } from '../../src/background/services/vaultRouterService';
import { resolvePath } from '../../src/background/pathResolver';
import type { ClipPayload } from '../../src/shared/types';
import type { VaultRouterConfig } from '../../src/shared/types/vault';
import type { ClassificationResult } from '../../src/background/services/classificationService';
import {
  captureGlobalSnapshot,
  restoreGlobalSnapshot,
  installJsdom,
  assignGlobalValues,
  mockDate
} from '../utils/globalTestHelpers';
import {
  createChromeMock,
  type ChromeStorageGet,
  type ChromeStorageSet,
  type ChromeChangeListener
} from '../utils/chromeMocks';
import { createE2eOptionsRepository } from '../utils/e2eOptionsRepository';

describe('deepseek ai chat integration', () => {
  const deepseekUrl = 'https://chat.deepseek.com/c/session-123';
  let globalSnapshot: ReturnType<typeof captureGlobalSnapshot>;
  let restoreDate: (() => void) | null = null;

  beforeEach(() => {
    restoreDate = mockDate('2025-03-04T05:06:07Z');
    globalSnapshot = captureGlobalSnapshot();

    const storageGetMock = vi.fn<ChromeStorageGet>((_keys, callback) => {
      callback({
        options: {
          aiChat: { includeTimestamps: true, userName: 'Analyst' },
          deepResearch: { pureMode: false }
        }
      });
    });
    const storageSetMock = vi.fn<ChromeStorageSet>((_items, callback) => {
      callback?.();
    });
    const addListenerMock: (listener: ChromeChangeListener) => void = vi.fn();
    const removeListenerMock: (listener: ChromeChangeListener) => void = vi.fn();

    const chromeMock = createChromeMock({
      get: storageGetMock,
      set: storageSetMock,
      addListener: addListenerMock,
      removeListener: removeListenerMock
    });
    assignGlobalValues({ chrome: chromeMock });
  });

  afterEach(() => {
    restoreDate?.();
    restoreDate = null;
    restoreGlobalSnapshot(globalSnapshot);
  });

  it('parses DeepSeek chat and builds markdown plus routing metadata', async () => {
    const html = readFileSync(
      join(process.cwd(), 'tests/fixtures/ai-chat/deepseek-code.html'),
      'utf8'
    );
    const dom = new JSDOM(html, { url: deepseekUrl });
    installJsdom(dom, { includeLocalStorage: false });

    const { createDefaultExtractorRegistry } =
      await import('../../src/content/extractors/registry');
    const registry = createDefaultExtractorRegistry({
      optionsRepository: createE2eOptionsRepository({
        aiChat: { includeTimestamps: true, userName: 'Analyst' },
        deepResearch: { pureMode: false }
      })
    });
    const clip = await registry.extract({ document: dom.window.document, url: deepseekUrl });

    expect(clip.type).toBe('ai_chat');
    expect(clip.meta.platform).toBe('deepseek');
    expect(clip.meta.model).toContain('DeepSeek');
    expect(clip.markdown).toContain('```python');
    expect(clip.markdown).toContain('def greet(name):');
    expect(clip.markdown).not.toMatch(/Copy/);

    const clipPayload: ClipPayload = {
      type: clip.type,
      markdown: clip.markdown,
      title: clip.title,
      meta: clip.meta
    };

    const vaultRouterConfig: VaultRouterConfig = {
      vaults: [
        {
          id: 'default',
          name: 'Default Vault',
          httpsUrl: 'https://default.local:27124/',
          httpUrl: 'http://default.local:27123/',
          vault: 'Default',
          apiKey: 'default-key',
          isDefault: true,
          rules: []
        },
        {
          id: 'deepseek-ai',
          name: 'DeepSeek Vault',
          httpsUrl: 'https://deepseek.local:27124/',
          httpUrl: 'http://deepseek.local:27123/',
          vault: 'DeepSeekAI',
          apiKey: 'deepseek-key',
          rules: [
            {
              id: 'rule-deepseek',
              vaultId: 'deepseek-ai',
              type: 'domain',
              pattern: '*.deepseek.com',
              enabled: true,
              priority: 90
            }
          ]
        }
      ],
      defaultVaultId: 'default'
    };

    const merged = mergeOptions({
      domainMappings: {
        'chat.deepseek.com': 'deepseek'
      },
      templates: {
        ai: 'AI/{platform}/{yyyy}/{mm}/{dd}/{title}.md'
      },
      vaultRouter: vaultRouterConfig
    });

    const options = {
      ...merged,
      vaultRouter: vaultRouterConfig
    };

    const selection = selectVaultForClip(options, clipPayload);
    expect(selection.vault?.id).toBe('deepseek-ai');
    expect(selection.context.type).toBe('ai_chat');
    expect(selection.context.domain).toBe('chat.deepseek.com');

    const classification: ClassificationResult = {
      type: 'ai_chat',
      ai_platform: 'deepseek',
      topics: [],
      tags: [],
      status: 'success'
    };
    const filePath = resolvePath(
      options.templates,
      clipPayload,
      classification,
      options.domainMappings
    );
    expect(filePath).toBe('AI/deepseek/2025/03/04/代码片段.md');
  });

  it.each(['growth', 'delayed', 'rewind'])(
    'checks DeepSeek virtual windows during %s',
    async (scenario) => {
      const dom = new JSDOM(
        `<!doctype html>
      <html lang="en">
        <head>
          <title>Comparison of Three Leading AI Companies - DeepSeek</title>
        </head>
        <body>
          <main>
            <div class="ds-virtual-list ds-virtual-list--printable ds-scroll-area ds-scroll-area--enabled">
              <div class="ds-virtual-list-visible-items"></div>
            </div>
          </main>
        </body>
      </html>`,
        { url: deepseekUrl, pretendToBeVisual: true }
      );
      installJsdom(dom, { includeLocalStorage: false });

      const doc = dom.window.document;
      const scroller = doc.querySelector<HTMLElement>('.ds-virtual-list--printable');
      const visibleItems = doc.querySelector<HTMLElement>('.ds-virtual-list-visible-items');
      if (!scroller || !visibleItems) {
        throw new Error('Expected DeepSeek virtual list fixture nodes');
      }

      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 700 });

      let total = scenario === 'growth' ? 1400 : 2800;
      Object.defineProperty(scroller, 'scrollHeight', { get: () => total });
      const seen: number[] = [];
      function render() {
        if (!scroller || !visibleItems) throw new Error('Missing list');
        const y = scroller.scrollTop;
        seen.push(y);
        if (y > 0) total = 2800;
        const first = y === 0 ? 0 : y < 1000 ? 1 : y < 1700 ? 2 : scenario === 'rewind' ? 0 : 3;
        visibleItems.innerHTML = [first, first + 1, first + 2]
          .map((i) =>
            i % 2
              ? '<div class="ds-message" data-message-id="m' +
                i +
                '"><div class="ds-markdown ds-assistant-message-main-content"><p>answer ' +
                i +
                '</p></div></div>'
              : '<div class="ds-message" data-message-id="m' +
                i +
                '"><div class="fbb737a4">question ' +
                i +
                '</div></div>'
          )
          .join('');
      }
      render();
      let generation = 0;
      let target = -1;
      scroller.addEventListener('scroll', () => {
        if (scenario !== 'delayed') return render();
        if (target === scroller.scrollTop) return;
        target = scroller.scrollTop;
        const requested = ++generation;
        const tick = (n: number): void => {
          dom.window.requestAnimationFrame(() => {
            if (generation !== requested) return;
            if (n === 1) render();
            else tick(n - 1);
          });
        };
        tick(10);
      });
      const { createDefaultExtractorRegistry } =
        await import('../../src/content/extractors/registry');
      const registry = createDefaultExtractorRegistry({
        optionsRepository: createE2eOptionsRepository({
          aiChat: { includeTimestamps: true, userName: 'Analyst' },
          deepResearch: { pureMode: false }
        })
      });

      const pending = registry.extract({ document: doc, url: deepseekUrl });
      if (scenario === 'rewind') {
        await expect(pending).rejects.toMatchObject({
          context: { parserDiagnosticCodes: ['deepseek_history_gap'] }
        });
        expect(scroller.scrollTop).toBe(0);
        return;
      }
      const clip = await pending;
      expect(scroller.scrollTop).toBe(0);

      expect(seen).toContain(2100);
      expect(clip.markdown).toContain('answer 5');
      expect(clip.meta.messageCount).toBe(6);
    }
  );
  it('hydrates DeepSeek virtualized messages before parsing from a bottom scroll position', async () => {
    const dom = new JSDOM(
      `<!doctype html>
      <html lang="en">
        <head>
          <title>Comparison of Three Leading AI Companies - DeepSeek</title>
        </head>
        <body>
          <main>
            <div class="ds-virtual-list ds-virtual-list--printable ds-scroll-area ds-scroll-area--enabled">
              <div class="ds-virtual-list-visible-items"></div>
            </div>
          </main>
        </body>
      </html>`,
      { url: deepseekUrl, pretendToBeVisual: true }
    );
    installJsdom(dom, { includeLocalStorage: false });

    const doc = dom.window.document;
    const scroller = doc.querySelector<HTMLElement>('.ds-virtual-list--printable');
    const visibleItems = doc.querySelector<HTMLElement>('.ds-virtual-list-visible-items');
    if (!scroller || !visibleItems) {
      throw new Error('Expected DeepSeek virtual list fixture nodes');
    }

    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 700 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 5200 });

    const renderTopWindow = () => {
      visibleItems.innerHTML = `
        <div class="d29f3d7d ds-message _63c77b1"><div class="fbb737a4">please u use a table to summery three ai company different</div></div>
        <div class="ds-message _63c77b1"><div class="ds-markdown ds-assistant-message-main-content"><p>Of course! Here is a table that summarizes and compares three leading AI companies.</p></div></div>
        <div class="d29f3d7d ds-message _63c77b1"><div class="fbb737a4">i need u use least four layers text to show more things</div></div>
        <div class="ds-message _63c77b1"><div class="ds-markdown ds-assistant-message-main-content"><p>Of course. Here is a more detailed layered breakdown.</p></div></div>
        <div class="d29f3d7d ds-message _63c77b1"><div class="fbb737a4">please give me some code block example html markdown js ts python</div></div>
        <div class="ds-message _63c77b1"><div class="ds-markdown ds-assistant-message-main-content"><p>Here are code examples in HTML, Markdown, JavaScript, TypeScript, and Python.</p></div></div>`;
    };

    const renderBottomWindow = () => {
      visibleItems.innerHTML = `
        <div class="ds-message _63c77b1"><div class="ds-markdown ds-assistant-message-main-content"><p>Of course! Here is a table that summarizes and compares three leading AI companies.</p></div></div>
        <div class="d29f3d7d ds-message _63c77b1"><div class="fbb737a4">i need u use least four layers text to show more things</div></div>
        <div class="ds-message _63c77b1"><div class="ds-markdown ds-assistant-message-main-content"><p>Of course. Here is a more detailed layered breakdown.</p></div></div>
        <div class="d29f3d7d ds-message _63c77b1"><div class="fbb737a4">please give me some code block example html markdown js ts python</div></div>
        <div class="ds-message _63c77b1"><div class="ds-markdown ds-assistant-message-main-content"><p>Here are code examples in HTML, Markdown, JavaScript, TypeScript, and Python.</p></div></div>`;
    };

    // Model absolute row positions even though jsdom has no layout engine.
    function positionRows(first: number) {
      visibleItems?.querySelectorAll('.ds-message').forEach((element, index) => {
        const view = element.ownerDocument.defaultView;
        if (!view) throw new Error('Missing virtual list window');
        element.getBoundingClientRect = () =>
          new view.DOMRect(0, (first + index) * 800 - (scroller?.scrollTop ?? 0), 600, 800);
      });
    }
    scroller.addEventListener('scroll', () => {
      if (scroller.scrollTop <= 0) {
        renderTopWindow();
        positionRows(0);
      } else {
        renderBottomWindow();
        positionRows(1);
      }
    });

    renderBottomWindow();
    positionRows(1);
    scroller.scrollTop = 4500;

    const { createDefaultExtractorRegistry } =
      await import('../../src/content/extractors/registry');
    const registry = createDefaultExtractorRegistry({
      optionsRepository: createE2eOptionsRepository({
        aiChat: { includeTimestamps: true, userName: 'Analyst' },
        deepResearch: { pureMode: false }
      })
    });

    const clip = await registry.extract({ document: doc, url: deepseekUrl });

    expect(clip.meta.messageCount).toBe(6);
    expect(clip.markdown).toContain('message_count: 6');
    expect(clip.markdown).toMatch(/^# 1 Analyst/m);
    expect(clip.markdown.indexOf('# 1 Analyst')).toBeLessThan(
      clip.markdown.indexOf('# 2 DeepSeek')
    );
    expect(clip.markdown).toContain('> please u use a table to summery three ai company different');
    expect(scroller.scrollTop).toBe(4500);
  });
});
