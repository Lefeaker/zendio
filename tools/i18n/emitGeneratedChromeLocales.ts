import { CHROME_STATIC_KEYS, type ChromeStaticKey } from '../../src/i18n/catalog/static';
import type { LangCode } from '../../src/i18n/catalog/languages';
import { getLanguageFallbackChain, getWebExtensionLocaleFolder } from '../../src/i18n/config';
import type { CompiledCatalog } from './compileCatalog';

interface ChromeLocaleMessageDescriptor {
  message: string;
}

type ChromeLocaleMessages = Record<ChromeStaticKey, ChromeLocaleMessageDescriptor>;

function hasStaticCatalogs(compiled: CompiledCatalog): boolean {
  return Object.values(compiled.staticCatalogs).some(
    (catalog) => catalog !== undefined && Object.keys(catalog).length > 0
  );
}

function resolveStaticMessage(
  compiled: CompiledCatalog,
  language: LangCode,
  key: ChromeStaticKey
): string {
  for (const fallback of getLanguageFallbackChain(language)) {
    const value = compiled.staticCatalogs[fallback]?.[key];
    if (typeof value === 'string') {
      return value;
    }
  }

  throw new Error(`Missing static translation "${key}" for locale ${language}`);
}

function buildLocaleMessages(compiled: CompiledCatalog, language: LangCode): ChromeLocaleMessages {
  return Object.fromEntries(
    CHROME_STATIC_KEYS.map((key) => [
      key,
      { message: resolveStaticMessage(compiled, language, key) }
    ])
  ) as ChromeLocaleMessages;
}

export function emitGeneratedChromeLocales(compiled: CompiledCatalog): Map<string, string> {
  if (!hasStaticCatalogs(compiled)) {
    return new Map();
  }

  const localeCodes = [...new Set(compiled.sourceLocaleCodes)] as LangCode[];
  const artifacts = new Map<string, string>();

  for (const language of localeCodes) {
    const folder = getWebExtensionLocaleFolder(language);
    if (!folder) continue;
    const messages = buildLocaleMessages(compiled, language);
    // The toolbar and the full-page context menu invoke the same command.
    const clipFullPage = compiled.locales[language]?.clipFullPage;
    const browserMessages = clipFullPage
      ? { ...messages, clipFullPage: { message: clipFullPage } }
      : messages;
    artifacts.set(
      `public/_locales/${folder}/messages.json`,
      `${JSON.stringify(browserMessages, null, 2)}\n`
    );
  }

  return artifacts;
}
