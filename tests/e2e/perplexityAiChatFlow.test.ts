import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

import { mergeOptions } from '../../src/shared/config/optionsMerger';
import { selectVaultForClip } from '../../src/background/services/vaultRouterService';
import { resolvePath } from '../../src/background/pathResolver';
import { repositoryContainer } from '../../src/shared/di/serviceRegistry';
import { DI_TOKENS } from '../../src/shared/di/tokens';
import type { ClipPayload } from '../../src/shared/types';
import type { VaultRouterConfig } from '../../src/shared/types/vault';
import type { ClassificationResult } from '../../src/background/services/classificationService';
import { installJsdom } from '../utils/globalTestHelpers';
import { useAiChatFlowEnvironment } from './utils/aiChatFlowEnvironment';

describe('perplexity ai chat integration', () => {
  const perplexityUrl = 'https://www.perplexity.ai/search/ai-research-thread';
  useAiChatFlowEnvironment();

  it('parses Perplexity chat and routes output to a dedicated vault', async () => {
    const html = readFileSync(
      join(process.cwd(), 'tests/fixtures/ai-chat/perplexity.html'),
      'utf8'
    );
    const dom = new JSDOM(html, { url: perplexityUrl });

    installJsdom(dom);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    vi.stubGlobal('HTMLOListElement', dom.window.HTMLOListElement);
    vi.stubGlobal('HTMLUListElement', dom.window.HTMLUListElement);
    vi.stubGlobal('HTMLLIElement', dom.window.HTMLLIElement);

    const { createDefaultExtractorRegistry } =
      await import('../../src/content/extractors/registry');
    const optionsRepository = {
      get: vi.fn().mockResolvedValue({
        aiChat: { includeTimestamps: true, userName: 'Analyst' },
        deepResearch: { pureMode: false }
      })
    };
    repositoryContainer.reset();
    repositoryContainer.registerSingleton(
      DI_TOKENS.IOptionsRepository,
      () => optionsRepository as never
    );
    const registry = createDefaultExtractorRegistry({
      optionsRepository: optionsRepository as never
    });
    const clip = await registry.extract({ document: dom.window.document, url: perplexityUrl });

    expect(clip.type).toBe('ai_chat');
    expect(clip.title).toBe('AI Research Thread');
    expect(clip.meta.platform).toBe('perplexity');
    expect(clip.meta.model).toBe('Sonar Pro');
    expect(clip.markdown).toContain('Here is a concise overview.');
    expect(clip.markdown).toContain('OpenAI continues to lead frontier deployment.');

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
          id: 'perplexity-ai',
          name: 'Perplexity Vault',
          httpsUrl: 'https://perplexity.local:27124/',
          httpUrl: 'http://perplexity.local:27123/',
          vault: 'PerplexityAI',
          apiKey: 'perplexity-key',
          rules: [
            {
              id: 'rule-perplexity',
              vaultId: 'perplexity-ai',
              type: 'domain',
              pattern: 'perplexity.ai',
              enabled: true,
              priority: 80
            }
          ]
        }
      ],
      defaultVaultId: 'default'
    };

    const merged = mergeOptions({
      domainMappings: {
        'perplexity.ai': 'perplexity'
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
    expect(selection.vault?.id).toBe('perplexity-ai');

    const classification: ClassificationResult = {
      type: 'ai_chat',
      ai_platform: 'perplexity',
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
    expect(filePath).toBe('AI/perplexity/2025/03/04/AI Research Thread.md');
  });
});
