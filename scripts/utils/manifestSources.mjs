import { assertManifestCompatibleVersion, readPackageVersion } from './packageMetadata.mjs';

const SHARED_ACTION_ICONS = {
  16: 'icons/bannerlogo-16.png',
  32: 'icons/bannerlogo-32.png',
  48: 'icons/bannerlogo-48.png',
  128: 'icons/bannerlogo-128.png'
};

const SHARED_ICONS = {
  ...SHARED_ACTION_ICONS,
  256: 'icons/bannerlogo-256.png'
};

const SHARED_PERMISSIONS = [
  'activeTab',
  'scripting',
  'storage',
  'contextMenus',
  'notifications',
  'downloads'
];

const SHARED_HOST_PERMISSIONS = ['<all_urls>', 'http://127.0.0.1/*', 'https://127.0.0.1/*'];
const CLIP_PAGE_SUGGESTED_KEY = 'Alt+Shift+Z';
const WEB_ACCESSIBLE_RESOURCE_MATCHES = ['http://*/*', 'https://*/*'];
const BACKGROUND_ENTRYPOINT = 'background/index.js';
const FIREFOX_MIN_VERSION = '142.0';
const FIREFOX_DATA_COLLECTION_PERMISSIONS = {
  required: ['none'],
  optional: ['technicalAndInteraction']
};

const SHARED_WEB_ACCESSIBLE_RESOURCES = [
  {
    resources: [
      'chunks/*',
      'content/*',
      'i18n/locales/*',
      'i18n/schema/*',
      'icons/*',
      'local-vault-permission.html',
      'local-vault-permission.js',
      'styles/clipper/*',
      'ui/stitch-runtime/styles/*.css',
      'onboarding/*'
    ],
    matches: [...WEB_ACCESSIBLE_RESOURCE_MATCHES]
  }
];

const BILIBILI_BRIDGES = [
  {
    world: 'MAIN',
    name: 'bridge/bilibili-player',
    source: 'src/content/video/platforms/bilibiliPlayerMain.ts'
  },
  {
    world: 'ISOLATED',
    name: 'bridge/bilibili-frame',
    source: 'src/content/video/platforms/bilibiliPlayerFrame.ts'
  }
];
export const BILIBILI_ENTRYPOINTS = Object.fromEntries(
  BILIBILI_BRIDGES.map(({ name, source }) => [name, source])
);

export const MANIFEST_BROWSERS = ['chrome', 'firefox'];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createBaseManifest(options = {}) {
  const version =
    options.version === undefined
      ? readPackageVersion(options.rootDir)
      : assertManifestCompatibleVersion(options.version, 'manifest version override');

  return {
    manifest_version: 3,
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    version,
    default_locale: 'en',
    action: {
      default_title: '__MSG_clipFullPage__',
      default_icon: clone(SHARED_ACTION_ICONS)
    },
    commands: {
      _execute_action: {
        suggested_key: { default: CLIP_PAGE_SUGGESTED_KEY }
      }
    },
    icons: clone(SHARED_ICONS),
    permissions: [...SHARED_PERMISSIONS],
    host_permissions: [...SHARED_HOST_PERMISSIONS],
    background: {
      service_worker: BACKGROUND_ENTRYPOINT
    },
    options_ui: {
      page: 'options/index.html',
      open_in_tab: true
    },
    web_accessible_resources: clone(SHARED_WEB_ACCESSIBLE_RESOURCES)
  };
}

function applyBrowserOverrides(manifest, browser) {
  if (browser === 'chrome') {
    return {
      ...manifest,
      permissions: [...manifest.permissions, 'offscreen'],
      incognito: 'spanning',
      content_scripts: BILIBILI_BRIDGES.map(({ name, world }) => ({
        matches: ['https://www.bilibili.com/video/BV*'],
        js: [name + '.js'],
        run_at: 'document_start',
        world
      }))
    };
  }

  if (browser === 'firefox') {
    return {
      ...manifest,
      background: {
        scripts: [BACKGROUND_ENTRYPOINT]
      },
      content_scripts: [
        {
          matches: ['<all_urls>'],
          js: ['content/index.js'],
          run_at: 'document_end'
        }
      ],
      browser_specific_settings: {
        gecko: {
          id: 'zendio@sxnian.com',
          strict_min_version: FIREFOX_MIN_VERSION,
          data_collection_permissions: clone(FIREFOX_DATA_COLLECTION_PERMISSIONS)
        },
        gecko_android: {
          strict_min_version: FIREFOX_MIN_VERSION
        }
      }
    };
  }

  throw new Error(`Unsupported manifest browser target: ${browser}`);
}

export function createBrowserManifest(browser, options = {}) {
  return applyBrowserOverrides(createBaseManifest(options), browser);
}
