import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadLocaleDefinition } from '../../../src/i18n/locales';
import { RELEASE_LANGUAGE_ORDER } from '../../../src/i18n/catalog/languages';
import { getWebExtensionLocaleFolder } from '../../../src/i18n/config';

const root = process.cwd();
const publicLocalesDir = join(root, 'public', '_locales');
const rootLocalesDir = join(root, '_locales');

describe('WebExtension locale folders', () => {
  it('maps runtime locale codes with regional subtags to WebExtension folder names', () => {
    expect(getWebExtensionLocaleFolder('zh-CN')).toBe('zh_CN');
    expect(getWebExtensionLocaleFolder('zh-TW')).toBe('zh_TW');
    expect(getWebExtensionLocaleFolder('pt-BR')).toBe('pt_BR');
    expect(getWebExtensionLocaleFolder('es-419')).toBe('es_419');
    expect(getWebExtensionLocaleFolder('es-ES')).toBe('es');
  });

  it('ships exactly the 55 supported browser locales and keeps Urdu and Hong Kong Chinese in the UI', async () => {
    expect(getWebExtensionLocaleFolder('en-AU')).toBe('en_AU');
    const folders = (await readdir(publicLocalesDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name !== 'qps-ploc')
      .map((entry) => entry.name);
    const expected = RELEASE_LANGUAGE_ORDER.filter((code) => code !== 'ur' && code !== 'zh-HK').map(
      getWebExtensionLocaleFolder
    );
    expect(folders).toHaveLength(55);
    expect(new Set(folders)).toEqual(new Set(expected));
    expect(getWebExtensionLocaleFolder('ur')).toBeUndefined();
    expect(getWebExtensionLocaleFolder('zh-HK')).toBeUndefined();
  });

  it('localizes the toolbar action with the same full-page command used in the interface', async () => {
    for (const browser of ['manifest.json', 'manifest.firefox.json']) {
      expect(JSON.parse(await readFile(join(root, 'public', browser), 'utf8'))).toMatchObject({
        action: { default_title: '__MSG_clipFullPage__' }
      });
    }
    for (const code of RELEASE_LANGUAGE_ORDER) {
      const folder = getWebExtensionLocaleFolder(code);
      if (!folder) continue;
      const file = await readFile(join(publicLocalesDir, folder, 'messages.json'), 'utf8');
      const messages = await loadLocaleDefinition(code);
      expect(JSON.parse(file)).toMatchObject({
        clipFullPage: { message: messages.runtime.clipFullPage }
      });
    }
  });

  it('does not keep a root locale compatibility duplicate', async () => {
    await expect(readdir(rootLocalesDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
