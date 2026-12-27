import { describe, expect, it } from 'vitest';
import {
  type BrowserManifestTarget,
  createBrowserManifest
} from '../../../scripts/utils/manifestSources.mjs';
import { readPackageVersion } from '../../../scripts/utils/packageMetadata.mjs';

describe('manifestSources', () => {
  it('builds a chrome manifest with shared defaults and chrome-only fields', () => {
    const manifest = createBrowserManifest('chrome');

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe(readPackageVersion());
    expect(manifest.options_ui?.page).toBe('options/index.html');
    expect(manifest.permissions).toContain('offscreen');
    expect(manifest.incognito).toBe('spanning');
    expect(manifest.content_scripts).toEqual(
      ['MAIN', 'ISOLATED'].map((world) => ({
        matches: ['https://www.bilibili.com/video/BV*'],
        run_at: 'document_start',
        world,
        js: [world === 'MAIN' ? 'bridge/bilibili-player.js' : 'bridge/bilibili-frame.js']
      }))
    );
    expect(manifest.action?.default_popup).toBeUndefined();
    expect(manifest.browser_specific_settings).toBeUndefined();
    const war = (manifest as { web_accessible_resources?: unknown }).web_accessible_resources;
    expect(JSON.stringify(war)).not.toContain('<all_urls>');
    expect(JSON.stringify(war)).toContain('i18n/locales/*');
    expect(JSON.stringify(war)).toContain('i18n/schema/*');
    expect(JSON.stringify(war)).toContain('ui/stitch-runtime/styles/*.css');
    expect(JSON.stringify(war)).not.toContain('options/stitch/styles/*');
  });

  const targets: BrowserManifestTarget[] = ['chrome', 'firefox'];
  it.each(targets)('suggests a keyboard shortcut for the %s toolbar clip action', (browser) => {
    const manifest = createBrowserManifest(browser);

    expect(manifest.commands).toEqual({
      _execute_action: { suggested_key: { default: 'Alt+Shift+Z' } }
    });
  });

  it('builds a firefox manifest with firefox-only overrides', () => {
    const manifest = createBrowserManifest('firefox');
    const manifestWithSharedFields = manifest as {
      name?: string;
      description?: string;
      background?: {
        scripts?: string[];
        service_worker?: string;
      };
    };

    expect(manifest.action?.default_popup).toBeUndefined();
    expect(manifestWithSharedFields.name).toBe('__MSG_extName__');
    expect(manifestWithSharedFields.description).toBe('__MSG_extDescription__');
    expect(manifestWithSharedFields.background).toEqual({
      scripts: ['background/index.js']
    });
    expect(manifestWithSharedFields.background?.service_worker).toBeUndefined();
    expect(manifest.content_scripts).toEqual([
      {
        matches: ['<all_urls>'],
        js: ['content/index.js'],
        run_at: 'document_end'
      }
    ]);
    expect(manifest.permissions).not.toContain('offscreen');
    expect(manifest.browser_specific_settings?.gecko?.id).toBe('zendio@sxnian.com');
    expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe('142.0');
    expect(manifest.browser_specific_settings?.gecko?.data_collection_permissions).toEqual({
      required: ['none'],
      optional: ['technicalAndInteraction']
    });
    expect(manifest.browser_specific_settings?.gecko_android?.strict_min_version).toBe('142.0');
    expect(manifest.incognito).toBeUndefined();
    expect(
      JSON.stringify(
        (manifest as { web_accessible_resources?: Array<{ resources?: string[] }> })
          .web_accessible_resources
      )
    ).toContain('ui/stitch-runtime/styles/*.css');
  });

  it('allows release metadata checks to evaluate a version from an isolated root', () => {
    const manifest = createBrowserManifest('chrome', { version: '9.8.7' });

    expect(manifest.version).toBe('9.8.7');
  });
});
