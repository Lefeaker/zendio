import { LANGUAGE_CONFIG, type LangCode } from './config';

export function applyElementLanguage(
  element: Pick<Element, 'setAttribute'>,
  language: LangCode
): void {
  element.setAttribute('lang', language);
  element.setAttribute('dir', LANGUAGE_CONFIG[language]?.dir ?? 'ltr');
}
