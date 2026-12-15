import { applyElementLanguage } from '@i18n/elementLanguage';
import { mountLearningCenter } from './learning';
import {
  createDefaultPageI18nController,
  type PageI18nController,
  configureI18nStorage
} from '@i18n';
import { resolveRepository } from '../shared/di/serviceRegistry';
import { DI_TOKENS } from '../shared/di/tokens';
import { resolveZendioOfficialWebsiteUrl } from '../shared/links/zendioOfficialWebsite';
import type { INavigationRepository } from '../shared/repositories/INavigationRepository';
import {
  resolveOnboardingDependencies,
  resolveOptionalMessagingRepository,
  resolveOptionalOptionsRepository
} from './dependencies';
import type { BrowserTarget } from '../platform/interfaces/runtime';
import type {
  OnboardingControllerDependencies,
  OnboardingOptionsRepository,
  OnboardingPrivacyField,
  OnboardingPrivacyOptions,
  OnboardingPrivacySnapshot
} from './dependencies';
import { sendOnboardingTrackingEvent, type OnboardingTrackingRequest } from './onboardingAnalytics';
import { renderOnboardingResourceModal } from './resourceModal';
import type { OnboardingResourceId } from './resourceModal';
import { applyStoredOnboardingTheme } from './theme';
import { applyOnboardingConnectionGuideCopy } from './connectionGuideCopy';
import { LEARNING_PROGRESS_KEY, readLearningProgress } from '../shared/learningProgress';
import { completedLearningCount, PRACTICE_COURSES } from './progress';

let declarativeI18nController: PageI18nController | null = null;
let localFolderSupported = true;
let onboardingBrowserTarget: BrowserTarget = 'chrome';
let onboardingResourceAssetUrlResolver: ((path: string) => string) | undefined;

const DEFAULT_ONBOARDING_DOCUMENT_TITLE = 'Zendio';

function applyOnboardingDocumentResource(
  resource: ReturnType<PageI18nController['getCurrentResource']>
): void {
  if (typeof document === 'undefined' || !resource) {
    return;
  }

  applyElementLanguage(document.documentElement, resource.language);
  document.title = resource.messages.onboardingDocumentTitle || DEFAULT_ONBOARDING_DOCUMENT_TITLE;
  applyOnboardingConnectionGuideCopy(
    document,
    onboardingBrowserTarget,
    resource.messages,
    localFolderSupported
  );
}

async function ensureDeclarativeI18nController(): Promise<PageI18nController> {
  if (!declarativeI18nController) {
    const controller = createDefaultPageI18nController();
    await controller.load();

    if (typeof document !== 'undefined') {
      controller.mount(document);
    }

    declarativeI18nController = controller;
  }

  applyOnboardingDocumentResource(declarativeI18nController.getCurrentResource());
  return declarativeI18nController;
}

async function applyI18n(): Promise<void> {
  await ensureDeclarativeI18nController();
}

function getCurrentOnboardingLanguage(): string | null {
  const resourceLanguage = declarativeI18nController?.getCurrentResource()?.language;
  if (typeof resourceLanguage === 'string' && resourceLanguage.trim().length > 0) {
    return resourceLanguage;
  }

  if (typeof document === 'undefined') {
    return null;
  }

  const documentLanguage =
    document.documentElement.lang || document.documentElement.getAttribute('lang');
  return documentLanguage && documentLanguage.trim().length > 0 ? documentLanguage : null;
}

export class OnboardingController {
  private dependencies: OnboardingControllerDependencies | null;
  private readonly onboardingStartedAt: number;
  private readonly now: () => number;
  private startedTracked = false;
  private stopPrivacy?: () => void;
  private readonly listeners = new AbortController();
  private privacyRevision = 0;
  private privacyUnavailable = false;
  private initialized = false;

  dispose(): void {
    if (this.listeners.signal.aborted) return;
    this.listeners.abort();
    this.privacyRevision++;
    this.stopPrivacy?.();
  }

  constructor(
    private readonly navigationRepo: INavigationRepository,
    dependencies?: OnboardingControllerDependencies
  ) {
    this.dependencies = dependencies ?? null;
    this.now = dependencies?.now ?? Date.now;
    this.onboardingStartedAt = this.now();
  }

  initialize(): void {
    if (this.initialized || this.listeners.signal.aborted) return;
    this.initialized = true;
    this.bindEventHandlers();
    window.addEventListener(
      'focus',
      () => {
        if (this.privacyUnavailable) void this.initializePrivacyConsentControls();
      },
      { signal: this.listeners.signal }
    );
    void this.initializePrivacyConsentControls();
    void this.trackOnboardingStarted();
  }

  private getDependencies(): OnboardingControllerDependencies {
    if (!this.dependencies) {
      this.dependencies = resolveOnboardingDependencies();
    }
    return this.dependencies;
  }

  private getOptionsRepository(): OnboardingOptionsRepository | undefined {
    const provided = this.dependencies?.optionsRepository;
    return provided ?? resolveOptionalOptionsRepository();
  }

  private getMessagingRepository(): OnboardingControllerDependencies['messagingRepository'] {
    const provided = this.dependencies?.messagingRepository;
    return provided ?? resolveOptionalMessagingRepository();
  }

  private async hasAnalyticsConsent(): Promise<boolean> {
    const optionsRepository = this.getOptionsRepository();
    if (!optionsRepository) {
      return false;
    }

    try {
      const options = (await optionsRepository.get()) as {
        privacyPreferences?: { analytics?: boolean };
      };
      return options.privacyPreferences?.analytics === true;
    } catch {
      return false;
    }
  }

  private async sendTrackingRequest(request: OnboardingTrackingRequest): Promise<void> {
    const messagingRepository = this.getMessagingRepository();
    if (!messagingRepository || !(await this.hasAnalyticsConsent())) {
      return;
    }

    try {
      await sendOnboardingTrackingEvent(messagingRepository, request);
    } catch {
      // Ignore analytics failures so onboarding UX stays unaffected.
    }
  }

  private async trackOnboardingStarted(): Promise<void> {
    if (this.startedTracked) {
      return;
    }
    this.startedTracked = true;
    const source =
      new URL(location.href).searchParams.get('source') === 'options' ? 'options' : 'install';
    await this.sendTrackingRequest({ name: 'onboarding_started', source });
  }

  private async trackStepSkipped(stepNumber: number): Promise<void> {
    await this.sendTrackingRequest({ name: 'onboarding_skipped', stepNumber });
  }

  private async trackSupportAction(action: 'contact' | 'feedback' | 'docs'): Promise<void> {
    await this.sendTrackingRequest({ action, name: 'onboarding_support_action' });
  }

  private async trackOnboardingCompleted(): Promise<void> {
    await this.sendTrackingRequest({
      durationMs: this.getOnboardingDurationMs(),
      name: 'onboarding_completed'
    });
  }

  private getOnboardingDurationMs(): number {
    return this.now() - this.onboardingStartedAt;
  }

  private bindEventHandlers(): void {
    this.bindClick('openVault', () => {
      void this.navigationRepo.openVault();
    });

    this.bindClick('configureApiBtn', () => this.openOptionsForStep());
    this.bindClick('skipStep1Btn', () => this.handleSkipStep(1));

    this.bindClick('configureVaultsBtn', () => this.openOptionsForStep());
    this.bindClick('skipStep2Btn', () => this.handleSkipStep(2));

    this.bindClick('exploreSettingsBtn', () => this.openOptionsForStep());
    this.bindClick('skipStep3Btn', () => this.handleSkipStep(3));

    this.bindClick('exploreAuxiliaryBtn', () => this.openOptionsForStep());
    this.bindClick('skipStep4Btn', () => this.handleSkipStep(4));

    this.bindClick('termsOfUseLink', () => this.handleTermsOfUse(), { preventDefault: true });
    this.bindClick('privacyPolicyLink', () => this.handlePrivacyPolicy(), { preventDefault: true });
    this.bindCheckboxChange('onboardingAnalyticsConsent', (checked) =>
      this.persistPrivacyPreference('analytics', checked)
    );
    this.bindCheckboxChange('onboardingErrorReportingConsent', (checked) =>
      this.persistPrivacyPreference('errorReporting', checked)
    );
    this.bindClick('officialWebsiteLink', () => this.handleOfficialWebsite(), {
      preventDefault: true
    });
    this.bindClick('suggestionsLink', () => this.handleFeedback(), { preventDefault: true });
    this.bindClick('supportLink', () => this.handleSupport(), { preventDefault: true });
    this.bindClick('contactLink', () => this.handleContact(), { preventDefault: true });
    this.bindClick('changelogLink', () => this.handleChangelog(), { preventDefault: true });

    this.bindClick('skipOnboardingBtn', () => this.handleSkipOnboarding());
    this.bindClick('completeOnboardingBtn', () => this.handleCompleteOnboarding());
  }

  private bindClick(
    elementId: string,
    handler: () => void | Promise<void>,
    options?: { preventDefault?: boolean }
  ): void {
    const element = document.getElementById(elementId);
    if (!element) {
      return;
    }
    element.addEventListener(
      'click',
      (event) => {
        if (options?.preventDefault) {
          event.preventDefault();
        }
        void handler();
      },
      { signal: this.listeners.signal }
    );
  }

  private bindCheckboxChange(
    elementId: string,
    handler: (checked: boolean) => void | Promise<void>
  ): void {
    const element = document.getElementById(elementId);
    if (!(element instanceof HTMLInputElement)) {
      return;
    }
    element.addEventListener(
      'change',
      () => {
        void handler(element.checked);
      },
      { signal: this.listeners.signal }
    );
  }

  private async initializePrivacyConsentControls(): Promise<void> {
    const optionsRepository = this.getOptionsRepository();
    if (!optionsRepository) {
      this.setPrivacyUnavailable();
      return;
    }

    this.privacyUnavailable = false;
    const revision = ++this.privacyRevision;
    try {
      if (!this.stopPrivacy && typeof optionsRepository.onChange === 'function') {
        this.stopPrivacy = optionsRepository.onChange((options) => {
          if (this.listeners.signal.aborted) return;
          this.privacyRevision++;
          this.applyPrivacySnapshotToControls(this.normalizePrivacySnapshot(options));
        });
      }
      const snapshot = await optionsRepository.get();
      if (this.listeners.signal.aborted) return;
      if (revision === this.privacyRevision)
        this.applyPrivacySnapshotToControls(this.normalizePrivacySnapshot(snapshot));
    } catch {
      if (revision !== this.privacyRevision) return;
      this.setPrivacyUnavailable();
    }
  }

  private setPrivacyUnavailable() {
    this.privacyUnavailable = true;
    for (const id of ['onboardingAnalyticsConsent', 'onboardingErrorReportingConsent']) {
      const input = document.getElementById(id);
      if (input instanceof HTMLInputElement) input.indeterminate = true;
    }
  }

  private normalizePrivacySnapshot(
    options: OnboardingPrivacyOptions | null | undefined
  ): OnboardingPrivacySnapshot {
    const current = options?.privacyPreferences;
    return {
      analytics: Boolean(current?.analytics),
      errorReporting: Boolean(current?.errorReporting),
      debugMode: Boolean(current?.debugMode)
    };
  }

  private applyPrivacySnapshotToControls(snapshot: OnboardingPrivacySnapshot): void {
    this.privacyUnavailable = false;
    const analytics = document.getElementById('onboardingAnalyticsConsent');
    const errorReporting = document.getElementById('onboardingErrorReportingConsent');
    if (analytics instanceof HTMLInputElement) {
      analytics.indeterminate = false;
      analytics.checked = snapshot.analytics;
    }
    if (errorReporting instanceof HTMLInputElement) {
      errorReporting.indeterminate = false;
      errorReporting.checked = snapshot.errorReporting;
    }
  }

  private async persistPrivacyPreference(
    field: OnboardingPrivacyField,
    value: boolean
  ): Promise<void> {
    const optionsRepository = this.getOptionsRepository();
    if (!optionsRepository) {
      return;
    }

    const revision = ++this.privacyRevision;
    try {
      const committed = await optionsRepository.patch({
        path: ['privacyPreferences', field],
        value
      });
      if (revision === this.privacyRevision)
        this.applyPrivacySnapshotToControls(this.normalizePrivacySnapshot(committed));
      if (field === 'errorReporting') await this.applyRuntimePrivacySnapshot();
    } catch (error) {
      console.error('[onboarding] Failed to persist privacy preference:', error);
      if (revision === this.privacyRevision) await this.initializePrivacyConsentControls();
    }
  }

  private async applyRuntimePrivacySnapshot(): Promise<void> {
    try {
      const { applyOnboardingRuntimePrivacy } = await import('./runtimePrivacy');
      await applyOnboardingRuntimePrivacy();
    } catch {
      // Runtime privacy sync is best-effort; persisted Options state remains the source of truth.
    }
  }

  private async openOptionsForStep(): Promise<void> {
    try {
      await this.navigationRepo.openOptions();
    } catch (error) {
      console.error('[onboarding] Failed to open options page:', error);
    }
  }

  private async handleSkipStep(stepNumber: number): Promise<void> {
    await this.trackStepSkipped(stepNumber);
  }

  private async handleFeedback(): Promise<void> {
    try {
      await openOnboardingResourceModal('suggestions');
      await this.trackSupportAction('feedback');
    } catch (error) {
      console.error('[onboarding] Failed to open feedback page:', error);
    }
  }

  private async handleTermsOfUse(): Promise<void> {
    await openOnboardingResourceModal('terms-of-use');
  }

  private async handlePrivacyPolicy(): Promise<void> {
    await openOnboardingResourceModal('privacy-policy');
  }

  private async handleOfficialWebsite(): Promise<void> {
    try {
      await this.navigationRepo.openExternalLink(
        resolveZendioOfficialWebsiteUrl(getCurrentOnboardingLanguage())
      );
    } catch (error) {
      console.error('[onboarding] Failed to open official website:', error);
    }
  }

  private async handleSupport(): Promise<void> {
    try {
      await openOnboardingResourceModal('support');
      await this.trackSupportAction('docs');
    } catch (error) {
      console.error('[onboarding] Failed to show support options:', error);
    }
  }

  private async handleContact(): Promise<void> {
    await openOnboardingResourceModal('contact');
    await this.trackSupportAction('contact');
  }

  private async handleChangelog(): Promise<void> {
    await openOnboardingResourceModal('changelog');
  }

  private async handleSkipOnboarding(): Promise<void> {
    await this.completeOnboarding();
    await this.closeOnboardingTab();
  }

  private async handleCompleteOnboarding(): Promise<void> {
    await this.completeOnboarding();
    await this.closeOnboardingTab();
  }

  private async completeOnboarding(): Promise<void> {
    try {
      await this.getDependencies().storage.local.set('onboardingCompleted', true);
      let completed = false;
      try {
        const progress = readLearningProgress(
          await this.getDependencies().storage.local.get(LEARNING_PROGRESS_KEY)
        );
        completed = completedLearningCount(progress) === PRACTICE_COURSES.length;
      } catch {
        // Closing the guide is safe even when learning progress cannot be read.
      }
      if (completed) await this.trackOnboardingCompleted();
      else await this.trackStepSkipped(5);
      console.log('[onboarding] Onboarding marked as completed');
    } catch (error) {
      console.error('[onboarding] Failed to mark onboarding as completed:', error);
    }
  }

  private async closeOnboardingTab(): Promise<void> {
    try {
      const currentTab = await this.getDependencies().tabs.getCurrent();
      if (currentTab?.id !== undefined) {
        await this.getDependencies().tabs.remove(currentTab.id);
      }
    } catch (error) {
      console.error('[onboarding] Failed to close onboarding tab:', error);
    }
  }
}

let mountedController: OnboardingController | undefined;
let stopLearning: (() => void) | undefined;
export async function bootstrapOnboardingApp(): Promise<void> {
  const dependencies = resolveOnboardingDependencies();
  localFolderSupported = dependencies.localFolderSupported ?? true;
  onboardingBrowserTarget = dependencies.runtime?.getBrowserTarget() ?? 'chrome';
  onboardingResourceAssetUrlResolver = dependencies.runtime
    ? (path) => dependencies.runtime!.getURL(path)
    : undefined;
  configureI18nStorage(dependencies.storage.sync);
  await applyI18n();
  await applyStoredOnboardingTheme();
  const navigationRepo = resolveRepository<INavigationRepository>(DI_TOKENS.INavigationRepository);
  const controller = new OnboardingController(navigationRepo, dependencies);
  stopLearning?.();
  mountedController?.dispose();
  mountedController = controller;
  controller.initialize();
  const learningRoot = document.getElementById('learningRoot');
  if (learningRoot) {
    const stop = await mountLearningCenter(
      learningRoot,
      dependencies,
      navigationRepo,
      declarativeI18nController?.getCurrentResource()?.messages ?? {},
      dependencies.downloads
    );
    if (controller !== mountedController) {
      stop();
      return;
    }
    const release = () => {
      window.removeEventListener('pagehide', release);
      stopLearning = undefined;
      stop();
    };
    stopLearning = release;
    window.addEventListener('pagehide', release, { once: true });
  }
}

async function openOnboardingResourceModal(resourceId: OnboardingResourceId): Promise<void> {
  const controller = await ensureDeclarativeI18nController();
  const resource = controller.getCurrentResource();
  if (!resource) {
    return;
  }
  renderOnboardingResourceModal({
    language: resource.language,
    messages: resource.messages,
    resolveAssetUrl: onboardingResourceAssetUrlResolver,
    resourceId
  });
}
