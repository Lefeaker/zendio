import type { I18nBindingHandle, Messages } from '@i18n';
import type { RuntimeService } from '@platform/interfaces/runtime';
import type { StorageService } from '@platform/interfaces/storage';
import type { ErrorHandler } from '@shared/errors';
import type { IClipRepository } from '@shared/repositories/IClipRepository';
import type { IOptionsRepository } from '@shared/repositories/IOptionsRepository';
import type { ClipPayload } from '@shared/types';
import { DEFAULT_SETUP_URL } from '@shared/exportDestination';
import type { ClipPromptResponse } from '../application/clipPromptGateway';
import { clipPromptResult, confirmClip } from './clipperDialogDestination';
import { ensureContentI18n, getContentI18nBinder } from '../../i18n/context';
import {
  createClipperDialogDependencies,
  type ClipperDialogDependencies
} from './dialogDependencies';
import {
  incrementShortcutUsage,
  initializeDialogFragmentConfig,
  loadShortcutUsageCount,
  safeGetDialogMessages,
  subscribeToDialogFragmentConfig
} from './dialogServices';
import { updateDialogPosition } from './dialogPresenter';
import { restoreContentDialogFocus } from '@ui/hosts/content/contentDialogFocus';
import { ContentExportDestinationState } from '@content/shared/exportDestinationState';
import { createClipperExportIdentity, type ClipperExportIdentity } from '../utils/datetime';
import { reconcileLiveExportDestinationRow } from '@content/shared/exportDestinationState';
import { DialogSessionState, type DialogSessionOptions } from './dialogSessionState';
import {
  DOUBLE_ENTER_TIMEOUT,
  detectReaderMode,
  isModifierSubmitEvent,
  isPlainEnter,
  normalizeDialogComment
} from './dialogShortcuts';
import type { DragController } from '../shared/dragController';
import type { PopupCoordinator, PopupLifecycle } from '../../runtime/popupCoordinator';
import {
  cancelHostMount,
  mountClipperDialogHost,
  reserveHostMount,
  unmountClipperDialogHost,
  type HostMountToken
} from './clipperDialogHostAdapter';
import {
  setupClipperControls,
  handleClipperDismiss,
  resolveClipperDialogKeyboardMove
} from './clipperDialogInteractionController';
import { buildClipperDialogSurface } from './clipperDialogSurfaceAdapter';
import {
  createClipperDestinationPayload,
  createClipperDialogActions,
  createClipperDialogLabels,
  createClipperDialogSourceContext,
  resolveClipperDestinationId
} from './clipperDialogBuildContext';
import {
  disposeClipperDialogI18nHandles,
  getClipperDialogFallback,
  prepareClipperDialogI18nSurface,
  resolveClipperDialogMessage
} from './clipperDialogI18nBindings';
import {
  createClipperDialogLifecycleListeners,
  type ClipperDialogLifecycleListeners
} from './clipperDialogLifecycleListeners';
import {
  addClipperButtonShortcutHints,
  makeClipperTextareaReadonly,
  renderClipperShortcutHint,
  syncClipperTextareaHeight
} from './clipperDialogShortcutPresentation';
export type ClipperDialogAction = 'clip' | 'cancel' | 'reader' | 'video';
export type ClipperDialogResult = ClipPromptResponse;
export interface ClipperDialogOptions extends DialogSessionOptions {
  pagePayload?: ClipPayload;
  initialDestination?: import('@shared/exportDestination').ExportDestinationMetadata;
  dialogRegistry?: PopupCoordinator;
  storageService?: StorageService;
  errorHandler?: ErrorHandler;
}
export class ClipperDialog {
  readonly popupLifecycle: PopupLifecycle = { preserveOnTransientClose: true };
  private host: HTMLElement | null = null;
  private shadowRoot: ShadowRoot | null = null;
  private dialogSurface: HTMLDivElement | null = null;
  private textarea: HTMLTextAreaElement | null = null;
  private hintElement: HTMLDivElement | null = null;
  private dragController: DragController | null = null;
  private previousActiveElement: HTMLElement | null = null;
  private resolve: ((result: ClipperDialogResult) => void) | null = null;
  private i18nHandles: I18nBindingHandle[] = [];
  private dialogRegistry: PopupCoordinator | null = null;
  private unregisterDialog: (() => void) | null = null;
  private messages: Messages | null = null;
  private readonly sessionState = new DialogSessionState();
  private storageService: StorageService;
  private errorHandler: ErrorHandler;
  private runtimeService: RuntimeService;
  private clipRepo: IClipRepository;
  private optionsRepository: IOptionsRepository;
  private destinationState: ContentExportDestinationState | null = null;
  private selectedText = '';
  private exportIdentity: ClipperExportIdentity | undefined;
  private unsubscribeFragmentConfig: (() => void) | null = null;
  private hostMountToken: HostMountToken | null = null;
  private readonly lifecycleListeners: ClipperDialogLifecycleListeners;
  private get keyboardShortcutsEnabled(): boolean {
    return this.sessionState.keyboardShortcutsEnabled;
  }
  constructor(deps: Partial<ClipperDialogDependencies> = {}) {
    this.lifecycleListeners = createClipperDialogLifecycleListeners({
      getDocument: () => document,
      getWindow: () => window,
      getHost: () => this.host,
      getShadowRoot: () => this.shadowRoot,
      getDialogSurface: () => this.dialogSurface,
      getTextarea: () => this.textarea,
      onTextareaKeydown: this.onTextareaKeydown,
      onTextareaInput: this.onTextareaInput,
      onWindowKeydown: this.onWindowKeydown,
      closeRegisteredPopups: () => this.closeRegisteredPopups()
    });
    if (
      deps.storage &&
      deps.errorHandler &&
      deps.runtime &&
      deps.clipRepo &&
      deps.optionsRepository
    ) {
      this.storageService = deps.storage;
      this.errorHandler = deps.errorHandler;
      this.runtimeService = deps.runtime;
      this.clipRepo = deps.clipRepo;
      this.optionsRepository = deps.optionsRepository;
      return;
    }
    const resolved = createClipperDialogDependencies();
    this.storageService = deps.storage ?? resolved.storage;
    this.errorHandler = deps.errorHandler ?? resolved.errorHandler;
    this.runtimeService = deps.runtime ?? resolved.runtime;
    this.clipRepo = deps.clipRepo ?? resolved.clipRepo;
    this.optionsRepository = deps.optionsRepository ?? resolved.optionsRepository;
  }
  async show(selectedText: string, options?: ClipperDialogOptions): Promise<ClipperDialogResult> {
    const hostMountToken = (this.hostMountToken = reserveHostMount());
    if (options?.storageService) {
      this.storageService = options.storageService;
    }
    if (options?.errorHandler) {
      this.errorHandler = options.errorHandler;
    }
    this.sessionState.applyOptions(options);
    this.dialogRegistry = options?.dialogRegistry ?? null;
    this.popupLifecycle.kind = options?.pagePayload ? 'destination-review' : 'transient-popup';
    this.selectedText = selectedText;
    this.exportIdentity = createClipperExportIdentity();
    this.destinationState = new ContentExportDestinationState(
      this.optionsRepository,
      () => options?.pagePayload ?? this.createDestinationPayload(),
      this.runtimeService.getURL(DEFAULT_SETUP_URL)
    );
    if (options?.initialDestination)
      this.destinationState.applyMetadata(options.initialDestination);
    await loadShortcutUsageCount(this.sessionState, this.storageService, this.errorHandler);
    await initializeDialogFragmentConfig({
      clipRepo: this.clipRepo,
      state: this.sessionState,
      errorHandler: this.errorHandler
    });
    this.unsubscribeFragmentConfig = subscribeToDialogFragmentConfig({
      clipRepo: this.clipRepo,
      state: this.sessionState,
      previous: this.unsubscribeFragmentConfig
    });
    if (this.dialogRegistry) {
      this.unregisterDialog = this.dialogRegistry.register(this);
    } else {
      const existing = document.getElementById('obsidian-clipper-dialog');
      if (existing) {
        unmountClipperDialogHost(existing);
      }
    }
    this.previousActiveElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.sessionState.inReaderMode = detectReaderMode(document);
    if (!(await this.buildDialog(selectedText, hostMountToken))) {
      return { action: 'cancel', comment: '' };
    }
    this.destinationState.watch(
      (value) => this.shadowRoot && reconcileLiveExportDestinationRow(this.shadowRoot, value)
    );
    this.lifecycleListeners.attachLifecycleEventListeners();
    this.sessionState.shortcutsTemporarilyActivated = false;
    this.sessionState.resetPendingEnter();
    return new Promise<ClipperDialogResult>((resolve) => {
      this.resolve = resolve;
    });
  }
  remove(): void {
    cancelHostMount(this.hostMountToken);
    this.hostMountToken = null;
    this.destinationState?.dispose();
    this.unsubscribeFragmentConfig?.();
    this.unsubscribeFragmentConfig = null;
    if (this.unregisterDialog) {
      this.unregisterDialog();
      this.unregisterDialog = null;
    }
    this.disposeI18nHandles();
    this.detachDialogEventListeners();
    this.sessionState.resetPendingEnter();
    unmountClipperDialogHost(this.host);
    this.shadowRoot = null;
    this.host = null;
    this.destinationState = null;
    if (this.previousActiveElement) {
      const target = this.previousActiveElement;
      this.previousActiveElement = null;
      restoreContentDialogFocus(target);
    }
  }

  close(): void {
    this.finalize('cancel', '');
  }

  destroy(): void {
    this.remove();
  }

  private closeRegisteredPopups(): void {
    if (this.dialogRegistry) {
      this.dialogRegistry.closeAll();
      return;
    }
    this.close();
  }

  private async buildDialog(
    selectedText: string,
    hostMountToken: HostMountToken
  ): Promise<boolean> {
    await ensureContentI18n(document);
    const binder = getContentI18nBinder();
    this.messages = await safeGetDialogMessages(this.errorHandler);
    this.disposeI18nHandles();
    const source = createClipperDialogSourceContext(document);

    this.detachDialogEventListeners();
    unmountClipperDialogHost(this.host);
    const destination = await this.destinationState?.refresh();

    const surface = buildClipperDialogSurface({
      selectedText,
      iconUrl: this.resolveAssetUrl('icons/60x60/zendio_icon_clipt.png'),
      commentPlaceholder: this.getMessage(
        'commentPlaceholder',
        this.getFallback('commentPlaceholder')
      ),
      labels: createClipperDialogLabels({
        messages: this.messages,
        getMessage: (key, fallback) => this.getMessage(key, fallback),
        getFallback: (key) => this.getFallback(key)
      }),
      source,
      ...(destination ? { destination } : {}),
      actions: createClipperDialogActions({
        allowReaderMode: this.sessionState.allowReaderMode,
        readerModeBehavior: this.sessionState.readerModeBehavior,
        allowVideoMode: this.sessionState.allowVideoMode,
        getMessage: (key, fallback) => this.getMessage(key, fallback),
        getFallback: (key) => this.getFallback(key)
      }),
      handlers: {
        reader: () => this.finalize('reader', this.getCurrentComment()),
        video: () => this.finalize('video', this.getCurrentComment()),
        cancel: () => this.finalize('cancel', ''),
        clip: () => this.finalize('clip', this.getCurrentComment()),
        'resource:close': () => this.finalize('cancel', ''),
        'export-destination:select': (event) => {
          const id = resolveClipperDestinationId(event);
          if (!id) {
            return;
          }
          void this.selectDestination(id);
        }
      }
    });

    prepareClipperDialogI18nSurface({
      surface,
      binder,
      handles: this.i18nHandles,
      initialComment: this.sessionState.initialComment,
      readerModeBehavior: this.sessionState.readerModeBehavior,
      getFallback: (key) => this.getFallback(key)
    });
    const hostParts = await mountClipperDialogHost(surface, hostMountToken);
    if (!hostParts || !hostMountToken.valid) {
      if (hostParts) unmountClipperDialogHost(hostParts.host);
      if (this.hostMountToken === hostMountToken) this.remove();
      return false;
    }
    this.host = hostParts.host;
    this.shadowRoot = hostParts.shadowRoot;
    this.textarea = surface.querySelector<HTMLTextAreaElement>('.clipper-comment-textarea');
    this.hintElement = surface.querySelector<HTMLDivElement>('.clipper-comment-completed-hint');
    this.dialogSurface =
      surface.querySelector<HTMLDivElement>('.resource-modal') ?? (surface as HTMLDivElement);

    if (this.textarea?.value.trim()) this.syncTextareaHeight();
    this.dragController = setupClipperControls(surface, {
      shortcutsEnabled: this.keyboardShortcutsEnabled,
      move: (x, y) => this.updatePosition(x, y),
      clamp: this.onViewportChange,
      showHint: () => this.renderShortcutHint(),
      label: (key) => this.getMessage(key, this.getFallback(key))
    });
    this.lifecycleListeners.attachDialogEventListeners();

    queueMicrotask(() => {
      this.textarea?.focus();
      this.textarea?.select();
    });
    return true;
  }

  private readonly onTextareaKeydown = (event: KeyboardEvent): void => {
    if (!this.textarea) {
      return;
    }

    if (event.isComposing || event.keyCode === 229) {
      this.sessionState.resetPendingEnter();
      return;
    }
    if (event.repeat && event.key === 'Enter') {
      event.preventDefault();
      return;
    }
    if (this.handleModifierSubmit(event)) {
      return;
    }

    if (!isPlainEnter(event)) {
      this.sessionState.resetPendingEnter();
      return;
    }

    event.preventDefault();

    if (!this.sessionState.awaitingSecondEnter) {
      this.sessionState.beginPendingEnter(DOUBLE_ENTER_TIMEOUT, () => undefined);
      return;
    }

    this.sessionState.resetPendingEnter();

    if (this.sessionState.inReaderMode) {
      this.finalize('clip', this.getCurrentComment());
      return;
    }

    if (
      this.sessionState.keyboardShortcutsEnabled ||
      this.sessionState.shortcutsTemporarilyActivated
    ) {
      if (this.sessionState.shortcutsTemporarilyActivated) {
        void incrementShortcutUsage(this.sessionState, this.storageService, this.errorHandler);
      }
      this.finalize('reader', this.getCurrentComment());
      return;
    }

    this.sessionState.shortcutsTemporarilyActivated = true;
    makeClipperTextareaReadonly(this.textarea);
    this.renderShortcutHint();
    void this.addButtonShortcutHints();
  };

  private readonly onTextareaInput = (): void => {
    this.syncTextareaHeight();
  };

  private async selectDestination(id: string): Promise<void> {
    const comment = this.getCurrentComment();
    this.destinationState?.select(id);
    this.sessionState.initialComment = comment;
    if (this.shadowRoot)
      reconcileLiveExportDestinationRow(this.shadowRoot, await this.destinationState?.refresh());
  }
  private syncTextareaHeight(): void {
    syncClipperTextareaHeight(this.textarea);
  }

  private readonly onWindowKeydown = (event: KeyboardEvent): void => {
    if (!this.dialogSurface) {
      return;
    }

    if (
      handleClipperDismiss(event, this.dialogSurface, this.textarea, this.hintElement, () =>
        this.finalize('cancel', '')
      )
    )
      return;
    const move = resolveClipperDialogKeyboardMove(event);
    if (move.handled) {
      this.updatePosition(move.deltaX, move.deltaY, true);
      event.preventDefault();
    }
  };
  private finalize(action: ClipperDialogAction, comment: string): void {
    const state = this.destinationState;
    if (action === 'clip' && state && this.shadowRoot) {
      void confirmClip(state, this.shadowRoot, this.textarea, () => {
        if (state === this.destinationState) this.complete(action, comment);
      });
      return;
    }
    this.complete(action, comment);
  }
  private complete(action: ClipperDialogAction, comment: string): void {
    const resolver = this.resolve;
    this.resolve = null;
    resolver?.(clipPromptResult(action, comment, this.destinationState, this.exportIdentity));
    this.remove();
  }
  private readonly onViewportChange = () => this.updatePosition(0, 0, true);
  private detachDialogEventListeners(): void {
    window.removeEventListener('resize', this.onViewportChange);
    this.lifecycleListeners.detachDialogEventListeners();
    this.detachDragHandlers();
    this.lifecycleListeners.detachLifecycleEventListeners();
    this.textarea = null;
    this.hintElement = null;
    this.dialogSurface = null;
  }

  private createDestinationPayload(): ClipPayload {
    return createClipperDestinationPayload(document, this.selectedText, this.exportIdentity);
  }

  private updatePosition(deltaX: number, deltaY: number, relative = false): void {
    if (!this.dialogSurface) {
      return;
    }

    const nextPosition = updateDialogPosition(this.dialogSurface, deltaX, deltaY, relative);
    this.dragController?.setPosition(nextPosition);
  }

  private renderShortcutHint(): void {
    renderClipperShortcutHint(this.hintElement, {
      getMessage: (key, fallback) => this.getMessage(key, fallback),
      getFallback: (key) => this.getFallback(key)
    });
  }

  private addButtonShortcutHints(): void {
    addClipperButtonShortcutHints(this.dialogSurface, {
      getMessage: (key, fallback) => this.getMessage(key, fallback),
      getFallback: (key) => this.getFallback(key)
    });
  }

  private handleModifierSubmit(event: KeyboardEvent): boolean {
    if (!this.textarea || !isModifierSubmitEvent(event)) {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    if (this.sessionState.shortcutsTemporarilyActivated) {
      void incrementShortcutUsage(this.sessionState, this.storageService, this.errorHandler);
    }
    this.finalize('clip', this.getCurrentComment());
    return true;
  }

  private getCurrentComment(): string {
    return normalizeDialogComment(this.textarea?.value);
  }
  private resolveAssetUrl(path: string): string {
    try {
      return this.runtimeService.getURL(path);
    } catch {
      return path;
    }
  }

  private getFallback<Key extends keyof Messages>(key: Key): string {
    return getClipperDialogFallback(key);
  }

  private getMessage<Key extends keyof Messages>(key: Key, fallback: string): string {
    return resolveClipperDialogMessage(this.messages, key, fallback);
  }

  private disposeI18nHandles(): void {
    disposeClipperDialogI18nHandles(this.i18nHandles);
  }

  private detachDragHandlers(): void {
    this.dragController?.detach();
    this.dragController = null;
  }
}
