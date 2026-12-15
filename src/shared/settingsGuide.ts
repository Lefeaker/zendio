import type { Messages } from '../i18n/messages';

/** Stable links shared by learning pages and the actual Options walkthrough. */
export const SETTINGS_GUIDE_SECTIONS = {
  overview: 'overview',
  appearance: 'overview',
  privacy: 'overview',
  vault: 'storage',
  rest: 'storage',
  routing: 'storage',
  sources: 'capture-sources',
  video: 'capture-sources',
  attachments: 'capture-sources',
  reading: 'capture-behavior',
  highlight: 'capture-behavior',
  selection: 'capture-behavior',
  context: 'capture-behavior',
  shortcuts: 'capture-behavior',
  output: 'output',
  mappings: 'output',
  yaml: 'output',
  maintenance: 'maintenance',
  diagnostics: 'maintenance',
  ai: 'maintenance'
} as const;
export type SettingsGuideStep = keyof typeof SETTINGS_GUIDE_SECTIONS;
export const SETTINGS_GUIDE_BASICS: readonly SettingsGuideStep[] = [
  'overview',
  'vault',
  'selection',
  'output'
];

export function settingsGuidePath(step: SettingsGuideStep): string {
  const route = step === 'overview' ? '&guideMode=basics' : '';
  return `options/index.html?guide=${step}${route}#section-${SETTINGS_GUIDE_SECTIONS[step]}`;
}

type ConnectionGuideKeys = {
  title: keyof Messages;
  description: keyof Messages;
  details: readonly (keyof Messages)[];
};

const REST_GUIDE_KEYS: ConnectionGuideKeys = {
  title: 'step1Title',
  description: 'step1Description',
  details: [
    'step1Detail1',
    'step1Detail2',
    'step1Detail3',
    'step1Detail4',
    'step1Detail5',
    'step1Detail6'
  ]
};

const LOCAL_GUIDE_KEYS: ConnectionGuideKeys = {
  title: 'step1ChromeTitle',
  description: 'step1ChromeDescription',
  details: [
    'step1ChromeDetail1',
    'step1ChromeDetail2',
    'step1ChromeDetail3',
    'step1ChromeDetail4',
    'step1ChromeDetail5',
    'step1ChromeDetail6'
  ]
};

export function connectionGuideKeys(
  firefox: boolean,
  localFolderSupported = true
): ConnectionGuideKeys {
  if (firefox) return REST_GUIDE_KEYS;
  return localFolderSupported
    ? LOCAL_GUIDE_KEYS
    : { ...REST_GUIDE_KEYS, description: 'settingsVaultRest' };
}

export function vaultGuideKey(firefox: boolean, localFolderSupported = true) {
  if (firefox) return 'settingsVaultFirefox';
  return localFolderSupported ? 'settingsVaultLocal' : 'settingsVaultRest';
}
