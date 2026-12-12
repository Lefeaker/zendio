import portHints from './portHints.json';
import { getLanguageFallbackChain, type LangCode } from '../config';
import type { ReleaseLangCode } from './languages';
import { RELEASE_LANGUAGE_ORDER, isReleaseLanguage, PSEUDO_LOCALE_CODE } from './languages';
import type { DynamicMessageKey, DynamicMessageTemplates } from './dynamicTypes';

export type { DynamicMessageKey, DynamicMessageTemplates } from './dynamicTypes';

export const DYNAMIC_MESSAGE_KEYS: readonly DynamicMessageKey[] = [
  'httpsUrlHint',
  'httpUrlHint',
  'vaultNamePlaceholder'
] as const;

export const DYNAMIC_MESSAGE_TEMPLATES = Object.fromEntries(
  RELEASE_LANGUAGE_ORDER.map((code) => [
    code,
    { ...portHints[code], vaultNamePlaceholder: '{vault}' }
  ])
) as Record<ReleaseLangCode, DynamicMessageTemplates>;

const ENGLISH_DYNAMIC_MESSAGE_TEMPLATES = DYNAMIC_MESSAGE_TEMPLATES.en;

const PSEUDO_ACCENT_MAP: Record<string, string> = {
  a: 'à',
  b: 'ƀ',
  c: 'ç',
  d: 'ď',
  e: 'è',
  f: 'ƒ',
  g: 'ğ',
  h: 'ĥ',
  i: 'ì',
  j: 'ĵ',
  k: 'ķ',
  l: 'ľ',
  m: 'ṁ',
  n: 'ñ',
  o: 'ò',
  p: 'ṕ',
  q: 'ʠ',
  r: 'ř',
  s: 'š',
  t: 'ť',
  u: 'ù',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž'
};

function pseudoLocalizeTemplate(template: string): string {
  let result = '';
  let inToken = false;

  for (const char of template) {
    if (char === '{') {
      inToken = true;
      result += char;
      continue;
    }
    if (char === '}') {
      inToken = false;
      result += char;
      continue;
    }
    if (inToken) {
      result += char;
      continue;
    }

    const lowercase = char.toLowerCase();
    const mapped = PSEUDO_ACCENT_MAP[lowercase];
    const transformed = mapped ? (char === lowercase ? mapped : mapped.toUpperCase()) : char;
    result += transformed;
    if (/[aeiou]/i.test(char)) {
      result += 'ː';
    }
  }

  return result.trim() ? `[${result}·${template.length}]` : result;
}

function createPseudoDynamicMessageTemplates(): DynamicMessageTemplates {
  return {
    httpsUrlHint: pseudoLocalizeTemplate(ENGLISH_DYNAMIC_MESSAGE_TEMPLATES.httpsUrlHint),
    httpUrlHint: pseudoLocalizeTemplate(ENGLISH_DYNAMIC_MESSAGE_TEMPLATES.httpUrlHint),
    vaultNamePlaceholder: pseudoLocalizeTemplate(
      ENGLISH_DYNAMIC_MESSAGE_TEMPLATES.vaultNamePlaceholder
    )
  };
}

const pseudoDynamicMessageTemplates =
  process.env.NODE_ENV !== 'production' ? createPseudoDynamicMessageTemplates() : null;

export function getDynamicMessageTemplates(language: LangCode): DynamicMessageTemplates {
  for (const candidate of getLanguageFallbackChain(language)) {
    if (
      process.env.NODE_ENV !== 'production' &&
      candidate === PSEUDO_LOCALE_CODE &&
      pseudoDynamicMessageTemplates
    ) {
      return pseudoDynamicMessageTemplates;
    }

    if (!isReleaseLanguage(candidate)) {
      continue;
    }

    const templates = DYNAMIC_MESSAGE_TEMPLATES[candidate];
    if (templates) {
      return templates;
    }
  }

  return ENGLISH_DYNAMIC_MESSAGE_TEMPLATES;
}
