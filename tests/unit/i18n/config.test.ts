import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { join } from 'node:path';
import {
  CHROME_STATIC_KEYS,
  DEFAULT_LANGUAGE,
  getConfiguredLanguageCodes,
  getLanguageFallbackChain,
  resolveLanguage
} from '../../../src/i18n/config';
import { getAvailableLanguages } from '../../../src/i18n';
import { getLocaleCodes, loadLocaleDefinition } from '../../../src/i18n/locales';

async function buildProductionBundle(entryPoint: string): Promise<string> {
  const result = await build({
    entryPoints: [join(process.cwd(), entryPoint)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    minify: true,
    logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': JSON.stringify('production')
    }
  });

  return result.outputFiles[0].text;
}

async function importProductionModule(entryPoint: string): Promise<Record<string, unknown>> {
  const text = await buildProductionBundle(entryPoint);
  const dataUrl = `data:text/javascript;base64,${Buffer.from(text).toString('base64')}#${Date.now()}`;
  return import(dataUrl) as Promise<Record<string, unknown>>;
}

describe('i18n config', () => {
  it('resolves pseudo locale aliases', () => {
    expect(resolveLanguage('pseudo')).toBe('qps-ploc');
    expect(resolveLanguage('qps_ploc')).toBe('qps-ploc');
  });

  it.each([
    ['en_US', 'en-US'],
    ['en-GB', 'en-GB'],
    ['pt_PT', 'pt-PT'],
    ['pt', 'pt-BR'],
    ['nb-NO', 'no'],
    ['tl-PH', 'fil'],
    ['iw-IL', 'he'],
    ['ar-EG', 'ar'],
    ['ur-PK', 'ur'],
    ['ur-IN', 'ur'],
    ['zh_HK', 'zh-HK'],
    ['zh-Hant-HK', 'zh-HK'],
    ['en_AU', 'en-AU']
  ])('resolves %s to %s', (input, expected) => {
    expect(resolveLanguage(input)).toBe(expected);
  });

  it('prefers the closest regional fallback for the new locales', () => {
    expect(getLanguageFallbackChain('zh_HK')).toEqual(['zh-HK', 'zh-TW', 'zh-CN', 'en']);
    expect(getLanguageFallbackChain('en_AU')).toEqual(['en-AU', 'en-GB', 'en']);
    expect(getLanguageFallbackChain('ur-PK')).toEqual(['ur', 'en']);
  });

  it('resolves base qps language code', () => {
    expect(resolveLanguage('qps')).toBe('qps-ploc');
  });

  it('keeps default language as English outside development', () => {
    expect(DEFAULT_LANGUAGE).toBe('en');
  });

  it('builds multi-level fallback chain for es-419', () => {
    expect(getLanguageFallbackChain('es-419')).toEqual(['es-419', 'es-ES', 'en']);
  });

  it('builds multi-level fallback chain for es-ES', () => {
    expect(getLanguageFallbackChain('es-ES')).toEqual(['es-ES', 'es-419', 'en']);
  });

  it('exposes extended metadata in available languages list', () => {
    const languages = getAvailableLanguages();
    const zhCN = languages.find((item) => item.code === 'zh-CN');
    expect(zhCN).toBeDefined();
    expect(zhCN?.nativeName).toBe('简体中文');
    expect(zhCN?.region).toBe('CN');
    expect(zhCN?.textExpansion).toBe(1);
  });

  it('keeps locale module registry in sync with configured language codes', () => {
    const configured = getConfiguredLanguageCodes();
    const modules = getLocaleCodes();

    expect(new Set(modules)).toEqual(new Set(configured));
  });

  it('ensures locale static messages provide required Chrome keys', async () => {
    const requiredKeys = new Set(CHROME_STATIC_KEYS);

    for (const code of getLocaleCodes()) {
      const definition = await loadLocaleDefinition(code);
      expect(definition.static).toBeDefined();
      for (const key of requiredKeys) {
        expect(definition.static?.[key]).toBeTruthy();
      }
    }
  });

  it('excludes pseudo locale from production language resolution', async () => {
    const module = await importProductionModule('src/i18n/config.ts');
    const getProductionCodes = module.getConfiguredLanguageCodes as () => string[];
    const resolveProductionLanguage = module.resolveLanguage as (input?: string) => string;
    const getProductionFallbackChain = module.getLanguageFallbackChain as (
      input?: string
    ) => string[];

    expect(getProductionCodes()).not.toContain('qps-ploc');
    expect(resolveProductionLanguage('pseudo')).toBe('en');
    expect(resolveProductionLanguage('qps-ploc')).toBe('en');
    expect(getProductionFallbackChain('qps-ploc')).toEqual(['en']);
  });

  it('excludes pseudo locale loader from production locale registry', async () => {
    const module = await importProductionModule('src/i18n/locales.ts');
    const getProductionLocaleCodes = module.getLocaleCodes as () => string[];
    const hasProductionLocaleLoader = module.hasLocaleLoader as (language: string) => boolean;

    expect(getProductionLocaleCodes()).not.toContain('qps-ploc');
    expect(hasProductionLocaleLoader('qps-ploc')).toBe(false);
  });

  it('omits pseudo locale metadata from production i18n bundles', async () => {
    const configBundle = await buildProductionBundle('src/i18n/config.ts');
    const localesBundle = await buildProductionBundle('src/i18n/locales.ts');
    const messagesBundle = await buildProductionBundle('src/i18n/messages.ts');

    expect(configBundle).not.toContain('qps-ploc');
    expect(configBundle).not.toContain('qps_ploc');
    expect(localesBundle).not.toContain('qps-ploc');
    expect(localesBundle).not.toContain('qps_ploc');
    expect(messagesBundle).not.toContain('qps-ploc');
    expect(messagesBundle).not.toContain('qps_ploc');
    expect(messagesBundle).not.toContain('Çòːñƒ');
  });
});
