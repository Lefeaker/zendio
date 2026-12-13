import { RELEASE_LANGUAGE_NAMES } from './releaseLanguageNames';

export type ReleaseLangCode = keyof typeof RELEASE_LANGUAGE_NAMES;
export type LangCode = ReleaseLangCode | PseudoLocaleCode;

export interface LanguageMetadata {
  label: string;
  dir: 'ltr' | 'rtl';
  englishName: string;
  nativeName: string;
  region: string;
  aliases?: string[];
  fallbacks?: LangCode[];
  textExpansion?: number;
}

export type PseudoLocaleCode = 'qps-ploc';

const BASE_LANGUAGE: LangCode = 'en';
export const DEFAULT_LANGUAGE: LangCode = BASE_LANGUAGE;
export const PSEUDO_LOCALE_ENABLED = process.env.NODE_ENV !== 'production';
export const PSEUDO_LOCALE_CODE = (
  process.env.NODE_ENV !== 'production' ? 'qps-ploc' : null
) as PseudoLocaleCode;

export const RELEASE_LANGUAGE_ORDER = Object.keys(RELEASE_LANGUAGE_NAMES) as ReleaseLangCode[];

const localeOverrides: Partial<Record<ReleaseLangCode, Partial<LanguageMetadata>>> = {
  en: { aliases: ['en-CA', 'en-IN', 'en_NZ'], fallbacks: [], textExpansion: 1 },
  'zh-CN': {
    aliases: ['zh', 'zh-Hans', 'zh_CN', 'zh-hans', 'zh-SG', 'zh_SG'],
    fallbacks: ['zh-TW', 'en'],
    textExpansion: 1
  },
  ja: { aliases: ['ja-JP', 'ja_JP'], textExpansion: 1.05 },
  de: { aliases: ['de-DE', 'de_DE', 'de-AT', 'de_AT', 'de-CH', 'de_CH'], textExpansion: 1.5 },
  fr: { aliases: ['fr-FR', 'fr_FR', 'fr-CA', 'fr_CA', 'fr-BE', 'fr_BE'], textExpansion: 1.3 },
  'es-ES': { aliases: ['es', 'es-ES', 'es_ES'], fallbacks: ['es-419', 'en'], textExpansion: 1.2 },
  'es-419': {
    aliases: ['es-419', 'es_419', 'es-MX', 'es_LA', 'es-AR', 'es-CO', 'es-CL', 'es-PE', 'es-VE'],
    fallbacks: ['es-ES', 'en'],
    textExpansion: 1.25
  },
  it: { aliases: ['it-IT', 'it_IT', 'it-CH', 'it_CH'], textExpansion: 1.25 },
  ko: { aliases: ['ko-KR', 'ko_KR'], textExpansion: 0.95 },
  'pt-BR': { aliases: ['pt', 'pt-BR', 'pt_BR'], fallbacks: ['pt-PT', 'en'], textExpansion: 1.25 },
  ru: { aliases: ['ru-RU', 'ru_RU'], textExpansion: 1.4 },
  'zh-TW': {
    aliases: ['zh-TW', 'zh_TW', 'zh-Hant', 'zh-hant'],
    fallbacks: ['zh-CN', 'en'],
    textExpansion: 1.05
  },
  fil: { aliases: ['tl', 'tl-PH'] },
  id: { aliases: ['in', 'in-ID'] },
  no: { aliases: ['nb', 'nb-NO', 'nn', 'nn-NO'] },
  'pt-PT': { fallbacks: ['pt-BR', 'en'] },
  he: { dir: 'rtl', aliases: ['iw', 'iw-IL'] },
  ar: { dir: 'rtl' },
  fa: { dir: 'rtl' },
  ur: { dir: 'rtl' },
  'zh-HK': { aliases: ['zh-Hant-HK'], fallbacks: ['zh-TW', 'zh-CN', 'en'] },
  'en-AU': { fallbacks: ['en-GB', 'en'] }
};

function createReleaseMetadata(code: ReleaseLangCode): LanguageMetadata {
  const [englishName, nativeName, region] = RELEASE_LANGUAGE_NAMES[code];
  return {
    label: nativeName,
    englishName,
    nativeName,
    region,
    dir: 'ltr',
    fallbacks: [BASE_LANGUAGE],
    ...localeOverrides[code]
  };
}

export const RELEASE_LANGUAGE_CONFIG = Object.fromEntries(
  RELEASE_LANGUAGE_ORDER.map((code) => [code, createReleaseMetadata(code)])
) as Record<ReleaseLangCode, LanguageMetadata>;

export const PSEUDO_LANGUAGE_CONFIG: Partial<Record<PseudoLocaleCode, LanguageMetadata>> =
  process.env.NODE_ENV !== 'production'
    ? {
        [PSEUDO_LOCALE_CODE]: {
          label: '[Pseudo]',
          dir: 'ltr',
          englishName: 'Pseudo',
          nativeName: 'Pseudo',
          region: 'TEST',
          aliases: ['pseudo', PSEUDO_LOCALE_CODE, 'qps_ploc', 'x-pseudo'],
          fallbacks: [BASE_LANGUAGE],
          textExpansion: 1.6
        }
      }
    : {};

export const LANGUAGE_CONFIG: Partial<Record<LangCode, LanguageMetadata>> = PSEUDO_LOCALE_ENABLED
  ? { ...RELEASE_LANGUAGE_CONFIG, ...PSEUDO_LANGUAGE_CONFIG }
  : RELEASE_LANGUAGE_CONFIG;

export const LANGUAGE_METADATA = LANGUAGE_CONFIG;

export const RELEASE_WEB_EXTENSION_LOCALE_FOLDERS = Object.fromEntries(
  RELEASE_LANGUAGE_ORDER.filter((code) => code !== 'ur' && code !== 'zh-HK').map((code) => [
    code,
    code === 'es-ES' ? 'es' : code.replace('-', '_')
  ])
) as Partial<Record<ReleaseLangCode, string>>;

export const WEB_EXTENSION_LOCALE_FOLDERS: Partial<Record<LangCode, string>> = PSEUDO_LOCALE_ENABLED
  ? { ...RELEASE_WEB_EXTENSION_LOCALE_FOLDERS, [PSEUDO_LOCALE_CODE]: PSEUDO_LOCALE_CODE }
  : RELEASE_WEB_EXTENSION_LOCALE_FOLDERS;

const RELEASE_LANGUAGE_SET = new Set<string>(RELEASE_LANGUAGE_ORDER);

export function isReleaseLanguage(code: string): code is ReleaseLangCode {
  return RELEASE_LANGUAGE_SET.has(code);
}

export function getRuntimeLanguageOrder(): LangCode[] {
  if (PSEUDO_LOCALE_ENABLED) {
    return [...RELEASE_LANGUAGE_ORDER, PSEUDO_LOCALE_CODE];
  }
  return [...RELEASE_LANGUAGE_ORDER];
}

export function getAvailableLanguageOrder(): LangCode[] {
  return process.env.NODE_ENV === 'development'
    ? getRuntimeLanguageOrder()
    : [...RELEASE_LANGUAGE_ORDER];
}

export interface AvailableLanguage {
  code: LangCode;
  name: string;
  dir: 'ltr' | 'rtl';
  nativeName: string;
  englishName: string;
  region: string;
  textExpansion: number;
}

export const AVAILABLE_LANGUAGE_ORDER = getAvailableLanguageOrder();

export const AVAILABLE_LANGUAGES: AvailableLanguage[] = AVAILABLE_LANGUAGE_ORDER.map((code) => {
  const meta = LANGUAGE_METADATA[code];
  if (!meta) {
    throw new Error(`Language metadata is not registered for ${code}`);
  }
  return {
    code,
    name: meta.label,
    dir: meta.dir,
    nativeName: meta.nativeName,
    englishName: meta.englishName,
    region: meta.region,
    textExpansion: meta.textExpansion ?? 1
  };
});

export const LANGUAGE_ALIASES: Partial<Record<LangCode, string[]>> = Object.fromEntries(
  getRuntimeLanguageOrder().map((code) => [code, [...(LANGUAGE_METADATA[code]?.aliases ?? [])]])
) as Partial<Record<LangCode, string[]>>;

export const LANGUAGE_FALLBACKS: Partial<Record<LangCode, LangCode[]>> = Object.fromEntries(
  getRuntimeLanguageOrder().map((code) => [code, [...(LANGUAGE_METADATA[code]?.fallbacks ?? [])]])
) as Partial<Record<LangCode, LangCode[]>>;

export function getConfiguredLanguageCodes(): LangCode[] {
  return getRuntimeLanguageOrder();
}

export function getWebExtensionLocaleFolder(code: LangCode): string | undefined {
  return WEB_EXTENSION_LOCALE_FOLDERS[code];
}
