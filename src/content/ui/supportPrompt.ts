import { createAnalyticsEventMessage } from '../../shared/analytics/analyticsEventMessage';
import type * as Analytics from '../../shared/types/analytics';
import type { UiMountable } from '../../ui/hosts/shared/contract';
import type {
  ReviewPromptState,
  SupportPromptMessages,
  SupportPromptOptions
} from './supportPrompt/types';
import type { PopupCoordinator, PopupLifecycle } from '../runtime/popupCoordinator';
import { resolveContentPopupCoordinator } from '../runtime/popupCoordinatorAccess';
import { createTaskSuccessSurfaceContent } from '@content/stitch/runtimeSurfaceContent';
import {
  renderStitchRuntimeSurface,
  type RuntimeSurfaceActionArgs
} from '@content/stitch/runtimeSurfaceRenderer';
import {
  panelStyleSheetManager,
  prepareStyleHost,
  revealStyleHost
} from '@content/shared/panels/styleSheetManager';
import {
  mapSeverityToStatus,
  resolveStatusMessage,
  resolveSupportPromptMessages,
  resolveSupportPromptProgress,
  resolveSupportPromptReason
} from './supportPromptMessages';
import {
  resolveSupportPromptDependencies,
  type SupportPromptDependencies
} from './supportPromptServices';
import { createSupportPromptToastLifecycle } from './supportPromptToastLifecycle';
import { getContentI18nResource, getContentMessages } from '../i18n/context';
import type { UserVisibleMessageDescriptor } from '../../shared/i18n/userVisibleMessageDescriptor';
import { ZENDIO_RESOURCE_LINKS, resolveZendioReviewUrl } from '@shared/links/zendioResourceLinks';
import { detectBrowser } from '@shared/utils/browserDetection';
import type { StyleAttachmentHandle } from '@ui/foundation/style-host';
const WECHAT_REWARD_ID = 'wechat-reward';
const REVIEW_STATE_STORAGE_KEY = 'support_prompt_review_state';
export class SupportPrompt implements UiMountable<
  SupportPromptOptions | undefined,
  SupportPromptOptions | undefined,
  Promise<void>
> {
  readonly popupLifecycle: PopupLifecycle = {};
  private activeMount: { host: HTMLElement; style: StyleAttachmentHandle } | null = null;
  private readonly deps: SupportPromptDependencies;
  private readonly popupCoordinator: PopupCoordinator | null;
  private readonly toastLifecycle: ReturnType<typeof createSupportPromptToastLifecycle>;
  private messagesPromise: Promise<SupportPromptMessages> | null = null;
  private reviewStatePromise: Promise<ReviewPromptState> | null = null;
  private unregisterPopup: (() => void) | null = null;
  private renderSequence = 0;
  constructor(private readonly doc: Document) {
    this.deps = resolveSupportPromptDependencies();
    this.popupCoordinator = resolveContentPopupCoordinator();
    this.toastLifecycle = createSupportPromptToastLifecycle({
      doc: this.doc,
      resolveReviewUrl: () => this.resolveReviewUrl(),
      resolveXiaohongshuFeedbackQrUrl: () => ZENDIO_RESOURCE_LINKS.xiaohongshuFeedbackQr,
      resolveMessages: () => this.resolveMessages(),
      getReviewState: () => this.getReviewState(),
      updateReviewState: (updates) => this.updateReviewState(updates),
      trackUsageEvent: (name, params) => this.trackUsageEvent(name, params)
    });
  }
  async show(options?: SupportPromptOptions): Promise<void> {
    const renderId = ++this.renderSequence;
    this.removeHost();
    const messages = await this.resolveMessages();
    if (renderId !== this.renderSequence) return;
    const resolvedError = options?.error;
    const promptStatus =
      options?.status ?? (resolvedError ? mapSeverityToStatus(resolvedError.severity) : 'success');
    const reason = resolveSupportPromptReason(resolvedError, options?.errorMessage);
    const vaultLabel = options?.vaultName?.trim();
    const runtimeMessages = getContentI18nResource()?.messages ?? (await getContentMessages());
    if (renderId !== this.renderSequence) return;
    const progress = options?.progress as
      | (NonNullable<SupportPromptOptions['progress']> & {
          message?: UserVisibleMessageDescriptor;
        })
      | undefined;
    const statusMessage = resolveStatusMessage({
      status: promptStatus,
      ...(vaultLabel ? { vaultLabel } : {}),
      ...(reason !== undefined && { reason }),
      messages,
      runtimeMessages,
      ...(resolvedError !== undefined && { error: resolvedError }),
      ...(progress?.message !== undefined ? { progressMessage: progress.message } : {}),
      ...(progress?.label ? { progressLabel: progress.label } : {})
    });
    const resolvedProgress = resolveSupportPromptProgress(options, promptStatus);
    const links: Array<{
      id?: string;
      icon: string;
      image?: string;
      imageAlt?: string;
      title: string;
      description?: string;
      url?: string;
    }> = [
      {
        icon: this.resolveAssetUrl('icons/ko-fi.svg'),
        title: messages.koFiTitle,
        description: messages.koFiDescription,
        url: ZENDIO_RESOURCE_LINKS.koFi
      },
      {
        id: WECHAT_REWARD_ID,
        icon: this.resolveAssetUrl('icons/wechat-reward.svg'),
        image: this.resolveAssetUrl('icons/wechat-reward-qr.jpg'),
        imageAlt: messages.afdianTitle,
        title: messages.afdianTitle,
        description: messages.afdianDescription
      }
    ];
    const appData = createTaskSuccessSurfaceContent();
    appData.taskSuccess = {
      ...appData.taskSuccess,
      status: promptStatus,
      statusMessage: statusMessage.text + (statusMessage.codeSuffix ?? ''),
      ...(promptStatus === 'success' && options?.savedPath && { savedPath: options.savedPath }),
      statusDetail: statusMessage.extraLine ?? '',
      progress: resolvedProgress,
      feedbackLabel: messages.feedbackGroupLabel,
      likeLabel: messages.likeLabel,
      dislikeLabel: messages.dislikeLabel,
      dismissLabel: messages.dismiss,
      likeToast: {
        ...appData.taskSuccess.likeToast,
        title: messages.likeThankYou,
        actions: [messages.reviewLinkLabel, messages.reviewAcknowledgedLabel]
      },
      dislikeToast: {
        ...appData.taskSuccess.dislikeToast,
        title: messages.dislikeToastTitle,
        actions: [
          messages.dislikeRedditLinkLabel,
          messages.dislikeQrLinkLabel,
          messages.githubTitle
        ]
      },
      supportChannels: links.map((link) => ({
        ...(link.id ? { id: link.id } : {}),
        title: link.title,
        icon: link.icon,
        ...(link.image ? { image: link.image } : {}),
        ...(link.imageAlt ? { imageAlt: link.imageAlt } : {}),
        ...(link.description ? { subtitle: link.description } : {}),
        ...(link.url ? { href: link.url } : {})
      })),
      ...(vaultLabel ? { defaultVaultName: vaultLabel } : {})
    };
    const surface = renderStitchRuntimeSurface({
      surfaceId: 'task-success',
      appData,
      actions: {
        'resource:close': () => this.hide(),
        'task-success:like': () => {
          void this.handleLikeClick();
        },
        'task-success:dislike': () => {
          void this.handleDislikeClick();
        },
        'task-success:support-image-toggle': (_event, args) => {
          this.handleSupportImageToggle(args);
        }
      }
    });
    if (options?.onVideo) {
      surface.querySelector('.task-success-window')?.setAttribute('data-on-video', '');
    }
    this.decorateSurface(surface);
    const host = this.doc.createElement('div');
    host.id = 'aiob-support-prompt';
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483647';
    host.style.pointerEvents = 'none';
    prepareStyleHost(host);
    host.dataset.aiobStyleReveal = 'true';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = panelStyleSheetManager.applyPromptTaskStyles(shadow);
    shadow.append(surface);
    this.doc.body.append(host);
    this.activeMount = { host, style };
    const styleReady = await revealStyleHost(host, style);
    if (!styleReady || renderId !== this.renderSequence || this.activeMount?.host !== host) {
      if (this.activeMount?.host === host) this.removeHost();
      return;
    }
    if (!this.unregisterPopup && this.popupCoordinator) {
      this.popupLifecycle.kind =
        promptStatus === 'progress' ||
        resolvedError?.code === 'FOLDER_REVIEW' ||
        progress?.message?.key === 'folderReview'
          ? 'save-progress'
          : 'transient-popup';
      const unregister = this.popupCoordinator.register(this);
      if (renderId !== this.renderSequence) return unregister();
      this.unregisterPopup = unregister;
    }
    queueMicrotask(() => host.focus());
    await this.toastLifecycle.preload();
  }
  mount(options?: SupportPromptOptions): Promise<void> {
    return this.show(options);
  }
  update(options?: SupportPromptOptions): Promise<void> {
    return this.show(options);
  }
  hide(): void {
    this.renderSequence += 1;
    this.removeHost();
  }
  private removeHost(): void {
    this.unregisterPopup?.();
    this.unregisterPopup = null;
    const mount = this.activeMount;
    this.activeMount = null;
    if (!mount) return;
    mount.style.dispose();
    mount.host.remove();
  }
  destroy(): void {
    this.hide();
    this.toastLifecycle.destroy();
  }
  private async handleLikeClick(): Promise<void> {
    this.hide();
    await this.toastLifecycle.handleLikeClick();
  }
  private decorateSurface(surface: HTMLElement): void {
    surface.style.pointerEvents = 'auto';
    const like = surface.querySelector<HTMLElement>('[data-action-id="task-success:like"]');
    const dislike = surface.querySelector<HTMLElement>('[data-action-id="task-success:dislike"]');
    like?.setAttribute('data-role', 'like-btn');
    dislike?.setAttribute('data-role', 'dislike-btn');
    surface
      .querySelector<HTMLElement>('.task-header-status')
      ?.setAttribute('data-role', 'status-text');
    surface
      .querySelector<HTMLElement>('.task-progress-track')
      ?.setAttribute('data-role', 'task-progress');
    surface
      .querySelector<HTMLElement>('.task-feedback-dismiss')
      ?.setAttribute('data-role', 'dismiss-text');
    const detail = surface.querySelector<HTMLElement>('.task-status-detail');
    detail?.setAttribute('data-role', 'status-detail');
    surface.querySelectorAll<HTMLAnchorElement>('.task-support-link[href]').forEach((link) => {
      link.addEventListener('click', () => {
        const target = link.href === ZENDIO_RESOURCE_LINKS.koFi ? 'ko-fi' : null;
        if (target) {
          void this.trackUsageEvent('support_link_clicked', { target });
        }
      });
    });
  }
  private async handleDislikeClick(): Promise<void> {
    this.hide();
    await this.toastLifecycle.handleDislikeClick();
  }
  private handleSupportImageToggle(args: RuntimeSurfaceActionArgs): void {
    const channelId = typeof args?.[0] === 'string' ? args[0] : null;
    const imageSrc = typeof args?.[1] === 'string' ? args[1] : null;
    const imageAlt = typeof args?.[2] === 'string' ? args[2] : undefined;
    if (!channelId || !imageSrc) {
      return;
    }
    void this.toastLifecycle.showRewardQr({ imageSrc, imageAlt });
  }
  private async resolveMessages(): Promise<SupportPromptMessages> {
    let messagesPromise = this.messagesPromise;
    if (messagesPromise === null) {
      messagesPromise = resolveSupportPromptMessages(this.doc);
      this.messagesPromise = messagesPromise;
    }
    return messagesPromise;
  }
  private resolveAssetUrl(path: string): string {
    try {
      return this.deps.runtime.getURL(path);
    } catch {
      return path;
    }
  }
  private resolveReviewUrl(): string {
    return resolveZendioReviewUrl(detectBrowser(), this.resolveReviewLocale());
  }
  private resolveReviewLocale(): string {
    const resource = getContentI18nResource();
    if (resource?.language) {
      return resource.language;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
      return navigator.language || 'en';
    }
    return 'en';
  }
  private async getReviewState(): Promise<ReviewPromptState> {
    if (this.reviewStatePromise === null) {
      this.reviewStatePromise = this.loadReviewState();
    }
    return this.reviewStatePromise;
  }
  private async loadReviewState(): Promise<ReviewPromptState> {
    try {
      const stored = await this.deps.storage.local.get<ReviewPromptState>(REVIEW_STATE_STORAGE_KEY);
      return stored ?? {};
    } catch (error) {
      console.warn('[support-prompt] Failed to load review prompt state:', error);
      return {};
    }
  }
  private async updateReviewState(updates: Partial<ReviewPromptState>): Promise<void> {
    const current = await this.getReviewState();
    const next: ReviewPromptState = { ...current, ...updates };
    try {
      await this.deps.storage.local.set(REVIEW_STATE_STORAGE_KEY, next);
      this.reviewStatePromise = Promise.resolve(next);
    } catch (error) {
      console.warn('[support-prompt] Failed to update review prompt state:', error);
    }
  }
  private async trackUsageEvent<EventName extends Analytics.UsageEventName>(
    name: EventName,
    params?: Analytics.UsageEventParamMap[EventName]
  ): Promise<void> {
    try {
      const payload = createAnalyticsEventMessage(name, params);
      await this.deps.messaging.send(payload as Analytics.AnalyticsRuntimeEventPayload);
    } catch (error) {
      console.debug('[support-prompt] Failed to send analytics event:', error);
    }
  }
}
export type { SupportPromptMessages, SupportPromptOptions } from './supportPrompt/types';
