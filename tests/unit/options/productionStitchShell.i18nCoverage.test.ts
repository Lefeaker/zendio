/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getMessagesForLanguage, type Messages } from '@i18n';
import type { ReleaseLangCode } from '@i18n/catalog/languages';
import { mountProductionStitchShell } from '@options/app/productionStitchShell';
import {
  createProductionStitchAppData,
  createProductionStitchSchemaContext
} from '@options/app/productionStitchShellContext';
import {
  applyOptionsToState,
  createInitialStitchState
} from '@options/app/productionStitchStateMapper';
import { DEFAULT_PRODUCTION_ENGLISH_MESSAGES } from '@options/stitch/schema/i18n';
import { previewContent } from '@options/stitch/content';
import { renderPreviewView, type RendererContext } from '@options/stitch/render/renderStitchView';
import { getFooterView, getResourceView, getSettingsView } from '@options/stitch/schema/registry';
import { previewUi } from '@options/stitch/ui/components';
import { el } from '@ui/stitch-runtime';
import { createSchemaContext as createBaseSchemaContext } from '../../utils/productionStitchAssertions';
import { expectNoChineseSettingsCopy } from '../../utils/optionsI18nTextAssertions';
import {
  asOptionsController,
  createCompleteOptions,
  createController,
  createEnglishPageMessages,
  findButton,
  flushPromises,
  queryRequired,
  setupProductionStitchShellTest
} from './productionStitchShell.helpers';

const SETTINGS_PANEL_IDS = [
  'overview',
  'storage',
  'capture-sources',
  'capture-behavior',
  'output',
  'maintenance'
];

const RESOURCE_MODAL_IDS = ['support', 'suggestions', 'contact', 'changelog'];

type RuntimeSurfaceId = 'clipper' | 'reader' | 'video' | 'video-floating-prompt' | 'task-success';

const RUNTIME_SURFACE_IDS: RuntimeSurfaceId[] = [
  'clipper',
  'reader',
  'video',
  'video-floating-prompt',
  'task-success'
];
const CHINESE_FALLBACK_PANEL_IDS = ['overview', 'storage', 'capture-behavior'];
const EXPECTED_XIAOHONGSHU_QR_CAPTIONS = {
  en: 'Scan with Xiaohongshu to join the group',
  'zh-CN': '使用小红书扫码入群',
  ja: '小紅書でQRコードを読み取ってグループに参加',
  de: 'Mit Xiaohongshu scannen und der Gruppe beitreten',
  fr: 'Scannez avec Xiaohongshu pour rejoindre le groupe',
  'es-ES': 'Escanea con Xiaohongshu para unirte al grupo',
  'es-419': 'Escanea con Xiaohongshu para unirte al grupo',
  it: 'Scansiona con Xiaohongshu per unirti al gruppo',
  ko: '샤오홍슈로 QR 코드를 스캔해 그룹에 참여하세요',
  'pt-BR': 'Escaneie com o Xiaohongshu para entrar no grupo',
  ru: 'Отсканируйте в Xiaohongshu, чтобы присоединиться к группе',
  'zh-TW': '使用小紅書掃碼入群',
  fil: 'I-scan gamit ang Xiaohongshu upang sumali sa grupo',
  id: 'Pindai dengan Xiaohongshu untuk bergabung ke grup',
  sw: 'Changanua kwa Xiaohongshu ili ujiunge na kikundi',
  ms: 'Imbas dengan Xiaohongshu untuk menyertai kumpulan',
  nl: 'Scan met Xiaohongshu om lid te worden van de groep',
  vi: 'Quét bằng Xiaohongshu để tham gia nhóm',
  tr: 'Gruba katılmak için Xiaohongshu ile tarayın',
  ca: 'Escaneja amb Xiaohongshu per unir-te al grup',
  da: 'Scan med Xiaohongshu for at blive medlem af gruppen',
  et: 'Grupiga liitumiseks skanni kood rakendusega Xiaohongshu',
  hr: 'Skenirajte aplikacijom Xiaohongshu da biste se pridružili grupi',
  lv: 'Skenējiet ar Xiaohongshu, lai pievienotos grupai',
  lt: 'Nuskaitykite kodą su „Xiaohongshu“, kad prisijungtumėte prie grupės',
  hu: 'Olvasd be a kódot a Xiaohongshu alkalmazással a csoporthoz való csatlakozáshoz',
  no: 'Skann med Xiaohongshu for å bli med i gruppen',
  pl: 'Zeskanuj kod w Xiaohongshu, aby dołączyć do grupy',
  'pt-PT': 'Leia o código com o Xiaohongshu para aderir ao grupo',
  ro: 'Scanează cu Xiaohongshu pentru a te alătura grupului',
  sk: 'Naskenujte kód pomocou Xiaohongshu a pridajte sa do skupiny',
  sl: 'Skenirajte kodo z aplikacijo Xiaohongshu in se pridružite skupini',
  fi: 'Liity ryhmään skannaamalla koodi Xiaohongshu-sovelluksella',
  sv: 'Skanna med Xiaohongshu för att gå med i gruppen',
  cs: 'Naskenujte kód pomocí Xiaohongshu a připojte se ke skupině',
  el: 'Σαρώστε με το Xiaohongshu για να μπείτε στην ομάδα',
  bg: 'Сканирайте с Xiaohongshu, за да се присъедините към групата',
  sr: 'Скенирајте код помоћу апликације Xiaohongshu да бисте се придружили групи',
  uk: 'Відскануйте код у Xiaohongshu, щоб приєднатися до групи',
  he: 'סרקו באמצעות Xiaohongshu כדי להצטרף לקבוצה',
  ar: 'امسح الرمز باستخدام Xiaohongshu للانضمام إلى المجموعة',
  fa: 'برای پیوستن به گروه، کد را با Xiaohongshu اسکن کنید',
  mr: 'गटात सामील होण्यासाठी Xiaohongshu वापरून कोड स्कॅन करा',
  hi: 'समूह में शामिल होने के लिए Xiaohongshu से कोड स्कैन करें',
  bn: 'গ্রুপে যোগ দিতে Xiaohongshu দিয়ে কোডটি স্ক্যান করুন',
  gu: 'જૂથમાં જોડાવા માટે Xiaohongshu વડે કોડ સ્કૅન કરો',
  ta: 'குழுவில் சேர Xiaohongshu மூலம் குறியீட்டை ஸ்கேன் செய்யவும்',
  te: 'గ్రూప్‌లో చేరడానికి Xiaohongshuతో కోడ్‌ను స్కాన్ చేయండి',
  kn: 'ಗುಂಪಿಗೆ ಸೇರಲು Xiaohongshu ಬಳಸಿ ಕೋಡ್ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ',
  ml: 'ഗ്രൂപ്പിൽ ചേരാൻ Xiaohongshu ഉപയോഗിച്ച് കോഡ് സ്കാൻ ചെയ്യുക',
  th: 'สแกนด้วย Xiaohongshu เพื่อเข้าร่วมกลุ่ม',
  am: 'ቡድኑን ለመቀላቀል ኮዱን በXiaohongshu ይቃኙ',
  'en-US': 'Scan with Xiaohongshu to join the group',
  'en-GB': 'Scan with Xiaohongshu to join the group',
  'en-AU': 'Scan with Xiaohongshu to join the group',
  'zh-HK': '用小紅書掃描二維碼加入群組',
  ur: 'گروپ میں شامل ہونے کے لیے Xiaohongshu سے کوڈ اسکین کریں'
} satisfies Record<ReleaseLangCode, string>;

const SURFACE_INITIAL_OPTIONS = {
  rest: {
    vault: 'Research Vault'
  }
};

function renderRequiredElement(
  rendered: ReturnType<typeof renderPreviewView>,
  description: string
): HTMLElement {
  if (!(rendered instanceof HTMLElement)) {
    throw new Error(`Missing rendered ${description}.`);
  }
  return rendered;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getResourceLinks(messages: Messages): Array<{ label: string; resourceId: string }> {
  return [
    { label: messages.privacyPolicyLink, resourceId: 'privacy-policy' },
    { label: messages.dataUsageLink, resourceId: 'data-usage' }
  ];
}

function createEnglishSchemaContext(messages: Messages) {
  const base = createBaseSchemaContext();
  return createProductionStitchSchemaContext({
    appData: base.appData,
    state: {
      ...base.state,
      previewLanguage: 'en'
    },
    language: 'en',
    messages
  });
}

function renderOnboardingPage(messages: Messages): HTMLElement {
  const context = createEnglishSchemaContext(messages);
  const view = getResourceView('onboarding', context);
  if (!view) {
    throw new Error('Missing onboarding preview view.');
  }

  return renderRequiredElement(
    renderPreviewView(view, {
      ...context,
      el,
      ui: previewUi,
      dispatch: vi.fn()
    } satisfies RendererContext),
    'onboarding preview'
  );
}

function renderRuntimeSurface(surfaceId: RuntimeSurfaceId, messages: Messages): HTMLElement {
  mountProductionStitchShell({
    controller: asOptionsController(createController()),
    initialOptions: SURFACE_INITIAL_OPTIONS,
    messages,
    language: 'en'
  });
  const draft = createCompleteOptions(SURFACE_INITIAL_OPTIONS);
  const appData = structuredClone(
    createProductionStitchAppData(draft, {
      maintenanceLog: previewContent.maintenanceLog
    })
  );

  const state = applyOptionsToState(createInitialStitchState(appData), draft, appData);
  state.previewLanguage = 'en';

  const context = createProductionStitchSchemaContext({
    appData,
    language: 'en',
    messages,
    state
  });

  const view = getFooterView(surfaceId, context);
  if (!view) {
    throw new Error(`Missing runtime surface view: ${surfaceId}.`);
  }

  const rendered = renderRequiredElement(
    renderPreviewView(view, {
      ...context,
      el,
      ui: previewUi,
      dispatch: vi.fn()
    } satisfies RendererContext),
    `runtime surface ${surfaceId}`
  );
  document.body.append(rendered);
  return rendered;
}

function renderSettingsPanel(
  panelId: (typeof SETTINGS_PANEL_IDS)[number],
  appData: typeof previewContent,
  messages: Messages | null
): HTMLElement {
  const draft = createCompleteOptions();
  const state = applyOptionsToState(createInitialStitchState(appData), draft, appData);
  state.previewLanguage = 'en';

  const context = createProductionStitchSchemaContext({
    appData,
    language: 'en',
    messages,
    state
  });

  const view = getSettingsView(panelId, context);
  if (!view) {
    throw new Error(`Missing settings view: ${panelId}.`);
  }

  const rendered = renderRequiredElement(
    renderPreviewView(view, {
      ...context,
      el,
      ui: previewUi,
      dispatch: vi.fn()
    } satisfies RendererContext),
    `settings panel ${panelId}`
  );
  document.body.append(rendered);
  return rendered;
}

function renderResourceModal(
  resourceId: string,
  appData: typeof previewContent,
  messages: Messages | null
): HTMLElement {
  const draft = createCompleteOptions();
  const state = applyOptionsToState(createInitialStitchState(appData), draft, appData);
  state.previewLanguage = 'en';

  const context = createProductionStitchSchemaContext({
    appData,
    language: 'en',
    messages,
    state
  });

  const view = getResourceView(resourceId, context);
  if (!view) {
    throw new Error(`Missing resource view: ${resourceId}.`);
  }

  const rendered = renderRequiredElement(
    renderPreviewView(view, {
      ...context,
      el,
      ui: previewUi,
      dispatch: vi.fn()
    } satisfies RendererContext),
    `resource modal ${resourceId}`
  );
  document.body.append(rendered);
  return rendered;
}

function createSchemaContextFromAppData(appData: typeof previewContent, messages: Messages | null) {
  const draft = createCompleteOptions(SURFACE_INITIAL_OPTIONS);
  const state = applyOptionsToState(createInitialStitchState(appData), draft, appData);
  state.previewLanguage = 'en';

  return createProductionStitchSchemaContext({
    appData,
    previewContent,
    language: 'en',
    messages,
    state
  });
}

function renderRuntimeSurfaceFromAppData(
  surfaceId: RuntimeSurfaceId,
  appData: typeof previewContent,
  messages: Messages | null
): HTMLElement {
  const draft = createCompleteOptions(SURFACE_INITIAL_OPTIONS);
  const state = applyOptionsToState(createInitialStitchState(appData), draft, appData);
  state.previewLanguage = 'en';

  const context = createProductionStitchSchemaContext({
    appData,
    language: 'en',
    messages,
    state
  });

  const view = getFooterView(surfaceId, context);
  if (!view) {
    throw new Error(`Missing runtime surface view: ${surfaceId}.`);
  }

  const rendered = renderRequiredElement(
    renderPreviewView(view, {
      ...context,
      el,
      ui: previewUi,
      dispatch: vi.fn()
    } satisfies RendererContext),
    `runtime surface ${surfaceId}`
  );
  document.body.append(rendered);
  return rendered;
}

describe('mountProductionStitchShell English residual coverage', () => {
  beforeEach(setupProductionStitchShellTest);

  it('keeps all six settings panels free of residual Chinese outside language options in English mode', async () => {
    const messages = await createEnglishPageMessages();

    mountProductionStitchShell({
      controller: asOptionsController(createController()),
      initialOptions: null,
      messages,
      language: 'en'
    });

    const failures: string[] = [];

    for (const panelId of SETTINGS_PANEL_IDS) {
      queryRequired<HTMLButtonElement>(`[data-nav-panel="${panelId}"]`).click();
      await flushPromises();
      try {
        expectNoChineseSettingsCopy(queryRequired<HTMLElement>(`[data-panel-id="${panelId}"]`));
      } catch (error) {
        failures.push(`Panel ${panelId}: ${getErrorMessage(error)}`);
      }
    }

    if (failures.length > 0) {
      throw new Error(failures.join('\n'));
    }
  });

  it('keeps production settings panels free of Chinese when selected catalog keys are missing', async () => {
    const baseMessages = await createEnglishPageMessages();
    const messages: Messages = {
      ...baseMessages,
      schemaOverviewUsageGroupTitle: '',
      clearAllAnalyticsData: '',
      schemaStorageTestConnectionButton: '',
      schemaCaptureBehaviorModifierConflictBrowser: '',
      readingExportModeLabel: ''
    };

    mountProductionStitchShell({
      controller: asOptionsController(createController()),
      initialOptions: null,
      messages,
      language: 'en'
    });

    for (const panelId of CHINESE_FALLBACK_PANEL_IDS) {
      queryRequired<HTMLButtonElement>(`[data-nav-panel="${panelId}"]`).click();
      await flushPromises();
      expectNoChineseSettingsCopy(queryRequired<HTMLElement>(`[data-panel-id="${panelId}"]`));
    }
  });

  it('keeps the onboarding page free of residual Chinese in English mode', async () => {
    expectNoChineseSettingsCopy(renderOnboardingPage(await createEnglishPageMessages()));
  });

  it('keeps every resource modal free of residual Chinese in English mode', async () => {
    const messages = await createEnglishPageMessages();

    mountProductionStitchShell({
      controller: asOptionsController(createController()),
      initialOptions: null,
      messages,
      language: 'en'
    });

    const failures: string[] = [];

    for (const resourceId of RESOURCE_MODAL_IDS) {
      queryRequired<HTMLButtonElement>(`[data-footer-panel="${resourceId}"]`).click();
      await flushPromises();

      const modal = queryRequired<HTMLElement>('.resource-modal-overlay');
      try {
        expectNoChineseSettingsCopy(modal);
      } catch (error) {
        failures.push(`Resource ${resourceId}: ${getErrorMessage(error)}`);
      }

      modal.click();
      await flushPromises();
    }

    for (const { label, resourceId } of getResourceLinks(messages)) {
      findButton(label).click();
      await flushPromises();

      const modal = queryRequired<HTMLElement>('.resource-modal-overlay');
      try {
        expectNoChineseSettingsCopy(modal);
      } catch (error) {
        failures.push(`Resource ${resourceId}: ${getErrorMessage(error)}`);
      }

      modal.click();
      await flushPromises();
    }

    if (failures.length > 0) {
      throw new Error(failures.join('\n'));
    }
  });

  it('localizes Xiaohongshu QR captions instead of sharing Chinese copy across English surfaces', async () => {
    for (const [language, expectedCaption] of Object.entries(EXPECTED_XIAOHONGSHU_QR_CAPTIONS)) {
      const messages = await getMessagesForLanguage(language as ReleaseLangCode);

      expect(messages.schemaResourceSuggestionsXiaohongshuQrCaption).toBe(expectedCaption);
      expect(messages.supportPromptDislikeQrCaption).toBe(expectedCaption);
    }

    const messages = await createEnglishPageMessages();
    expect(messages.schemaResourceSuggestionsXiaohongshuQrCaption).toBe(
      'Scan with Xiaohongshu to join the group'
    );
    expect(messages.supportPromptDislikeQrCaption).toBe('Scan with Xiaohongshu to join the group');
    expect(messages.schemaResourceSuggestionsXiaohongshuQrCaption).not.toMatch(/[\u4e00-\u9fff]/u);
    expect(messages.supportPromptDislikeQrCaption).not.toMatch(/[\u4e00-\u9fff]/u);
  });

  it('keeps every runtime surface preview free of residual Chinese in English mode', async () => {
    const messages = await createEnglishPageMessages();
    const failures: string[] = [];

    for (const surfaceId of RUNTIME_SURFACE_IDS) {
      let surface: HTMLElement | null = null;
      try {
        surface = renderRuntimeSurface(surfaceId, messages);
        expectNoChineseSettingsCopy(surface);
      } catch (error) {
        failures.push(`Surface ${surfaceId}: ${getErrorMessage(error)}`);
      } finally {
        surface?.remove();
      }
    }

    if (failures.length > 0) {
      throw new Error(failures.join('\n'));
    }
  });

  it('keeps production overview, privacy resource, and reader surface catalog-backed when messages is null', () => {
    const poisonedAppData = structuredClone(previewContent);
    poisonedAppData.overview.hero.description = 'RAW OVERVIEW SENTINEL';
    poisonedAppData.languageOptions[0] = {
      ...poisonedAppData.languageOptions[0],
      label: 'RAW LANGUAGE SENTINEL'
    };
    poisonedAppData.privacyExcluded[0] = 'RAW PRIVACY SENTINEL';
    poisonedAppData.resources.privacyPolicy.hero.description = 'RAW RESOURCE SENTINEL';
    poisonedAppData.resources.privacyPolicy.sections[0].body = 'RAW RESOURCE BODY SENTINEL';
    poisonedAppData.surfaces.clipper.selectedText = 'RAW RUNTIME SENTINEL';

    const overview = renderSettingsPanel('overview', poisonedAppData, null);
    expect(overview.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaOverviewHeroDescription
    );
    expect(overview.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.errorReportingNotCollectedContent
    );
    expect(overview.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaOverviewLanguageOptionEn
    );
    expect(overview.textContent).not.toContain('RAW OVERVIEW SENTINEL');
    expect(overview.textContent).not.toContain('RAW LANGUAGE SENTINEL');
    expect(overview.textContent).not.toContain('RAW PRIVACY SENTINEL');
    overview.remove();

    const privacyPolicy = renderResourceModal('privacy-policy', poisonedAppData, null);
    expect(privacyPolicy.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourcePrivacyPolicyDescription
    );
    expect(privacyPolicy.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourcePrivacyPolicyNotCollectedBody
    );
    expect(privacyPolicy.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourcePrivacyPolicyTelemetryBody
    );
    expect(privacyPolicy.textContent).not.toContain('RAW RESOURCE SENTINEL');
    expect(privacyPolicy.textContent).not.toContain('RAW RESOURCE BODY SENTINEL');
    privacyPolicy.remove();

    const clipper = renderRuntimeSurfaceFromAppData('clipper', poisonedAppData, null);
    expect(clipper.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaRuntimeClipperSelectedText
    );
    expect(clipper.textContent).not.toContain('RAW RUNTIME SENTINEL');
    clipper.remove();
  });

  it('keeps P03 resource views catalog-backed when messages is null', () => {
    const poisonedAppData = structuredClone(previewContent);
    poisonedAppData.resources.onboarding.hero.title = 'RAW ONBOARDING TITLE SENTINEL';
    poisonedAppData.resources.onboarding.hero.description = 'RAW ONBOARDING DESCRIPTION SENTINEL';
    poisonedAppData.resources.onboarding.steps[0] = {
      ...poisonedAppData.resources.onboarding.steps[0],
      title: 'RAW ONBOARDING STEP TITLE SENTINEL',
      description: 'RAW ONBOARDING STEP DESCRIPTION SENTINEL',
      bullets: ['RAW ONBOARDING BULLET SENTINEL']
    };
    poisonedAppData.resources.pluginSetup.hero.pills[0] = 'RAW PLUGIN PILL SENTINEL';
    poisonedAppData.resources.pluginSetup.ports[0] = [
      'RAW PLUGIN FIELD SENTINEL',
      'RAW PLUGIN VALUE SENTINEL'
    ];
    poisonedAppData.resources.pluginSetup.steps[0] = {
      ...poisonedAppData.resources.pluginSetup.steps[0],
      title: 'RAW PLUGIN STEP TITLE SENTINEL',
      body: 'RAW PLUGIN STEP BODY SENTINEL'
    };
    poisonedAppData.resources.pluginSetup.checks[0] = 'RAW PLUGIN CHECK SENTINEL';
    poisonedAppData.resources.support.channels[0] = {
      ...poisonedAppData.resources.support.channels[0],
      title: 'RAW SUPPORT TITLE SENTINEL',
      subtitle: 'RAW SUPPORT SUBTITLE SENTINEL'
    };
    poisonedAppData.resources.suggestions.channels[0] = {
      ...poisonedAppData.resources.suggestions.channels[0],
      title: 'RAW SUGGESTION TITLE SENTINEL',
      subtitle: 'RAW SUGGESTION SUBTITLE SENTINEL'
    };
    poisonedAppData.resources.contact.entries[0] = {
      ...poisonedAppData.resources.contact.entries[0],
      title: 'RAW CONTACT TITLE SENTINEL',
      subtitle: 'RAW CONTACT SUBTITLE SENTINEL'
    };
    poisonedAppData.resources.changelog.hero.title = 'RAW CHANGELOG TITLE SENTINEL';
    poisonedAppData.resources.changelog.hero.description = 'RAW CHANGELOG DESCRIPTION SENTINEL';
    poisonedAppData.resources.changelog.entries[0] = {
      ...poisonedAppData.resources.changelog.entries[0],
      bullets: ['RAW CHANGELOG BULLET SENTINEL']
    };

    const onboarding = renderResourceModal('onboarding', poisonedAppData, null);
    expect(onboarding.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceOnboardingTitle
    );
    expect(onboarding.textContent).toContain(DEFAULT_PRODUCTION_ENGLISH_MESSAGES.step1ChromeTitle);
    expect(onboarding.textContent).not.toContain('RAW ONBOARDING TITLE SENTINEL');
    expect(onboarding.textContent).not.toContain('RAW ONBOARDING DESCRIPTION SENTINEL');
    expect(onboarding.textContent).not.toContain('RAW ONBOARDING STEP TITLE SENTINEL');
    expect(onboarding.textContent).not.toContain('RAW ONBOARDING STEP DESCRIPTION SENTINEL');
    expect(onboarding.textContent).not.toContain('RAW ONBOARDING BULLET SENTINEL');
    onboarding.remove();

    const pluginSetup = renderResourceModal('plugin-setup', poisonedAppData, null);
    expect(pluginSetup.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceOnboardingTitle
    );
    expect(pluginSetup.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourcePluginSetupStep1
    );
    expect(pluginSetup.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourcePluginSetupChecklist1
    );
    expect(pluginSetup.textContent).not.toContain('RAW PLUGIN PILL SENTINEL');
    expect(pluginSetup.textContent).not.toContain('RAW PLUGIN FIELD SENTINEL');
    expect(pluginSetup.textContent).not.toContain('RAW PLUGIN VALUE SENTINEL');
    expect(pluginSetup.textContent).not.toContain('RAW PLUGIN STEP TITLE SENTINEL');
    expect(pluginSetup.textContent).not.toContain('RAW PLUGIN STEP BODY SENTINEL');
    expect(pluginSetup.textContent).not.toContain('RAW PLUGIN CHECK SENTINEL');
    pluginSetup.remove();

    const support = renderResourceModal('support', poisonedAppData, null);
    expect(support.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceSupportTitle
    );
    expect(support.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceSupportKoFiDescription
    );
    expect(support.textContent).not.toContain('RAW SUPPORT TITLE SENTINEL');
    expect(support.textContent).not.toContain('RAW SUPPORT SUBTITLE SENTINEL');
    support.remove();

    const suggestions = renderResourceModal('suggestions', poisonedAppData, null);
    expect(suggestions.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceSuggestionsTitle
    );
    expect(suggestions.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceSuggestionsDescription
    );
    expect(suggestions.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceSuggestionsXiaohongshuTitle
    );
    expect(suggestions.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceSuggestionsXiaohongshuDescription
    );
    expect(suggestions.querySelector('.resource-link-card')).toBeNull();
    expect(
      suggestions.querySelector<HTMLAnchorElement>(
        'a[href*="github.com/Lefeaker/Zendio/issues/new"]'
      )
    ).toBeTruthy();
    const xiaohongshuTrigger = suggestions.querySelector<HTMLButtonElement>(
      'button.resource-inline-popover-trigger[data-role="xiaohongshu-feedback-qr-trigger"]'
    );
    expect(xiaohongshuTrigger).toBeTruthy();
    expect(xiaohongshuTrigger?.hasAttribute('href')).toBe(false);
    expect(xiaohongshuTrigger?.hasAttribute('target')).toBe(false);
    const xiaohongshuPopoverHost = xiaohongshuTrigger?.closest<HTMLElement>(
      '.resource-inline-popover-host'
    );
    expect(xiaohongshuPopoverHost).toBeTruthy();
    expect(
      xiaohongshuPopoverHost
        ?.querySelector<HTMLImageElement>(
          '.resource-inline-popover img.resource-inline-popover-media'
        )
        ?.getAttribute('src')
    ).toBe('https://sxnian.com/products/zendio/xiaohongshu-feedback.jpg');
    expect(
      xiaohongshuPopoverHost?.querySelector<HTMLElement>('.resource-inline-popover-caption')
        ?.textContent
    ).toBe(DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceSuggestionsXiaohongshuQrCaption);
    expect(
      suggestions.querySelector<HTMLAnchorElement>('a[href="mailto:zendio@sxnian.com"]')
    ).toBeTruthy();
    expect(suggestions.textContent).not.toContain('RAW SUGGESTION TITLE SENTINEL');
    expect(suggestions.textContent).not.toContain('RAW SUGGESTION SUBTITLE SENTINEL');
    suggestions.remove();

    const contact = renderResourceModal('contact', poisonedAppData, null);
    expect(contact.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceContactTitle
    );
    expect(contact.textContent).toContain('If you appreciate this project or want to connect');
    expect(contact.querySelector('.resource-link-card')).toBeNull();
    expect(contact.textContent).not.toContain('https://www.reddit.com/user/sxnian/');
    expect(contact.textContent).not.toContain('https://github.com/Lefeaker');
    expect(contact.textContent).not.toContain('zendio@sxnian.com');
    expect(contact.querySelector<HTMLAnchorElement>('a[href="https://sxnian.com"]')).toBeTruthy();
    expect(
      contact.querySelector<HTMLAnchorElement>('a[href="https://www.reddit.com/user/sxnian/"]')
    ).toBeTruthy();
    expect(
      contact.querySelector<HTMLAnchorElement>('a[href="https://github.com/Lefeaker"]')
    ).toBeTruthy();
    expect(
      contact.querySelector<HTMLAnchorElement>('a[href="mailto:zendio@sxnian.com"]')
    ).toBeTruthy();
    expect(contact.textContent).not.toContain('RAW CONTACT TITLE SENTINEL');
    expect(contact.textContent).not.toContain('RAW CONTACT SUBTITLE SENTINEL');
    contact.remove();

    const changelog = renderResourceModal('changelog', poisonedAppData, null);
    expect(changelog.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceChangelogTitle
    );
    expect(changelog.textContent).toContain(
      DEFAULT_PRODUCTION_ENGLISH_MESSAGES.schemaResourceChangelogV020Bullet1
    );
    expect(changelog.textContent).not.toContain('RAW CHANGELOG TITLE SENTINEL');
    expect(changelog.textContent).not.toContain('RAW CHANGELOG DESCRIPTION SENTINEL');
    expect(changelog.textContent).not.toContain('RAW CHANGELOG BULLET SENTINEL');
    changelog.remove();
  });

  it('localizes sample preview metadata through catalog keys for zh-CN', async () => {
    const zhMessages = await getMessagesForLanguage('zh-CN');
    const context = createSchemaContextFromAppData(structuredClone(previewContent), zhMessages);

    expect(context.appData.storage.routingTypeOptions[2]?.label).toBe(
      zhMessages.ruleTypeUrlPattern
    );
    expect(context.appData.storage.vaults[1]?.name).toBe(
      zhMessages.schemaPreviewSampleVaultResearch
    );
    expect(context.appData.surfaces.clipper.source.title).toBe(
      zhMessages.schemaPreviewClipperSourceArticleTitle
    );
    expect(context.appData.surfaces.clipper.destination?.label).toBe(
      zhMessages.schemaPreviewSampleVaultResearch
    );
    expect(context.appData.surfaces.clipper.destination?.options[0]?.label).toBe(
      zhMessages.schemaPreviewSampleVaultResearch
    );
    expect(context.appData.surfaces.video.captures[1]?.summary).toBe(
      zhMessages.schemaPreviewVideoCaptureTwoSummary
    );
    expect(context.appData.surfaces.taskSuccess.likeToast.detail).toBe(
      zhMessages.schemaPreviewTaskSuccessLikeToastDetail
    );
    expect(context.appData.surfaces.taskSuccess.dislikeToast.detail).toBe(
      zhMessages.schemaPreviewTaskSuccessDislikeToastDetail
    );
  });

  it('keeps optional runtime surface destinations omitted when preview data has none', async () => {
    const zhMessages = await getMessagesForLanguage('zh-CN');
    const appData = structuredClone(previewContent);
    delete appData.surfaces.clipper.destination;
    delete appData.surfaces.reader.destination;
    delete appData.surfaces.video.destination;

    const context = createSchemaContextFromAppData(appData, zhMessages);

    expect('destination' in context.appData.surfaces.clipper).toBe(false);
    expect('destination' in context.appData.surfaces.reader).toBe(false);
    expect('destination' in context.appData.surfaces.video).toBe(false);
  });
});
