import { describe, expect, it } from 'vitest';
import { RELEASE_LANGUAGE_CONFIG, RELEASE_LANGUAGE_ORDER } from '@i18n/catalog/languages';
import { previewContent } from '@options/stitch/content';
import { createReleaseLanguageOptions } from '@options/stitch/languageOptions';

describe('Options language options registry', () => {
  it('uses the release language order and canonical codes', () => {
    const options = createReleaseLanguageOptions();
    expect(options.map((item) => item.value)).toEqual(RELEASE_LANGUAGE_ORDER);
    expect(options.map((item) => item.label)).toEqual(
      RELEASE_LANGUAGE_ORDER.map((code) => RELEASE_LANGUAGE_CONFIG[code].nativeName)
    );
    expect(options.map((item) => item.value)).not.toContain('es');
    expect(options.map((item) => item.value)).not.toContain('qps-ploc');
    expect(options).toHaveLength(57);
    expect(new Set(options.map(({ value }) => value))).toEqual(
      new Set(
        'am ar bg bn ca cs da de el en en-GB en-US es-ES es-419 et fa fi fil fr gu he hi hr hu id it ja kn ko lt lv ml mr ms nl no pl pt-BR pt-PT ro ru sk sl sr sv sw ta te th tr uk ur vi en-AU zh-CN zh-HK zh-TW'.split(
          ' '
        )
      )
    );
  });

  it('feeds production preview content from the same registry helper', () => {
    expect(previewContent.languageOptions).toEqual(createReleaseLanguageOptions());
  });
});
