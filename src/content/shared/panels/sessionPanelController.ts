import { getContentI18nResource } from '../../i18n/context';
import { RUNTIME_FALLBACK_MESSAGES } from '@i18n/catalog/runtimeFallbackMessages';
import { bindLearningUpdateNotice } from './learningUpdateNotice';
import { bindSessionPanelFirstUseGuide } from './sessionPanelFirstUseGuide';
import { bindSessionPanelFlush, refreshSessionPanelRecovery } from './sessionPanelRecovery';
import {
  renderStitchRuntimeSessionSurface,
  renderStitchRuntimeSessionTemplate,
  type RuntimeSurfaceHandle
} from '@content/stitch/runtimeSurfaceRenderer';
import type { RuntimeSessionSurfaceId, RuntimeSurfaceContent } from '@ui/stitch-runtime';
import { resolveContentPopupCoordinator } from '@content/runtime/popupCoordinatorAccess';
import { panelStyleSheetManager, prepareStyleHost, revealStyleHost } from './styleSheetManager';
import { bindSessionNotebook, type NotebookModel } from './sessionNotebook';
import type { SessionPanelCollapsePersistence } from './sessionPanelCollapsePersistence';
import type { StyleAttachmentHandle } from '@ui/foundation/style-host';
import type { PopupCoordinator } from '@content/runtime/popupCoordinator';
import { reconcileExportDestinationRow } from '@content/shared/exportDestinationDom';
import {
  bindSessionItemPreviewExpansion,
  prepareSessionItemPreviews
} from './sessionItemPreviewExpansion';
import { applyPersistedPanelDimensions, bindSessionPanelResize } from './sessionPanelResize';
import { preserveSessionPanelIcon } from './sessionPanelIconPersistence';
import {
  createKeyedSessionList,
  patchSessionElement,
  type KeyedSessionList
} from '@ui/stitch-runtime/render/keyedSessionList';

interface SessionItemTemplate {
  id: string;
  element: HTMLElement;
}

interface SessionPanelControllerOptions {
  mode: RuntimeSessionSurfaceId;
  host: HTMLElement;
  popupOwner: Parameters<PopupCoordinator['register']>[0];
  collapse: SessionPanelCollapsePersistence;
  content(): RuntimeSurfaceContent;
  runAfterFlush(action: () => void | Promise<void>): Promise<void>;
  callbacks: { notebook?: NotebookModel; onFinish(): void | Promise<void> };
  bindEvents(
    handle: RuntimeSurfaceHandle,
    onFinish: () => Promise<void>,
    shadow: ShadowRoot
  ): () => void;
}

export class SessionPanelController {
  private readonly handle: RuntimeSurfaceHandle;
  private readonly notebook?: ReturnType<typeof bindSessionNotebook>;
  private readonly popupCoordinator = resolveContentPopupCoordinator();
  private readonly items: KeyedSessionList<SessionItemTemplate>;
  private readonly unbindFlush?: () => void;
  private readonly disposeEvents: () => void;
  private readonly disposeLearningUpdate: () => void;
  private readonly disposeFirstUseGuide: () => void;
  private readonly disposeResize: () => void;
  private readonly disposePreviewExpansion: () => void;
  private readonly styleAttachment: StyleAttachmentHandle;
  private unregisterPopup: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly options: SessionPanelControllerOptions) {
    const { host, mode, callbacks } = options;
    const shadow = host.attachShadow({ mode: 'open' });
    prepareStyleHost(host);
    const appData = options.content();
    this.handle = renderStitchRuntimeSessionSurface({ surfaceId: mode, appData });
    const { sessionWindow, itemList } = this.handle;
    this.updateStatus(appData);
    shadow.replaceChildren(this.handle.root);
    const initial = collectItems(itemList, mode);
    this.items = createKeyedSessionList({
      container: itemList,
      keyOf: (item) => item.id,
      create: (item) => item.element.cloneNode(true) as HTMLElement,
      update: (element, item) => patchSessionElement(element, item.element),
      before: mode === 'video' ? itemList.querySelector('.session-add-capture-card') : null,
      initial: initial.map((item) => ({ key: item.id, element: item.element }))
    });
    const bindFlush = callbacks.notebook?.bindFlush?.bind(callbacks.notebook);
    this.disposeEvents = options.bindEvents(
      this.handle,
      async () => {
        // A bound session owns preparation for buttons, shortcuts and recovery.
        if (bindFlush) return callbacks.onFinish();
        if (this.notebook && !(await this.notebook.flush())) return;
        void options.runAfterFlush(() => callbacks.onFinish());
      },
      shadow
    );
    this.disposeLearningUpdate = bindLearningUpdateNotice(this.handle.root);
    this.disposeFirstUseGuide = bindSessionPanelFirstUseGuide(this.handle.root, mode);
    this.disposeResize = bindSessionPanelResize(this.handle.root);
    this.disposePreviewExpansion = bindSessionItemPreviewExpansion(this.handle.root);
    this.applyPresentation(this.handle.root);
    this.styleAttachment =
      mode === 'reader'
        ? panelStyleSheetManager.applyReaderStyles(shadow)
        : panelStyleSheetManager.applyVideoStyles(shadow);
    void revealStyleHost(host, this.styleAttachment).then((ready) => {
      if (!ready) this.dispose();
    });
    if (callbacks.notebook)
      this.notebook = bindSessionNotebook(this.handle, callbacks.notebook, mode);
    if (bindFlush && this.notebook)
      this.unbindFlush = bindSessionPanelFlush(sessionWindow, bindFlush, this.notebook.flush);
    void options.collapse.restore();
  }

  mount(target: HTMLElement = document.body): HTMLElement {
    if (!this.disposed && !this.options.host.isConnected) target.append(this.options.host);
    return this.options.host;
  }

  show(): void {
    if (this.disposed) return;
    this.options.host.dataset.aiobStyleReveal = 'true';
    this.mount();
    if (!this.options.host.hasAttribute('aria-busy')) this.options.host.hidden = false;
    if (!this.unregisterPopup && this.popupCoordinator) {
      this.unregisterPopup = this.popupCoordinator.register(this.options.popupOwner);
    }
  }

  hide(): void {
    delete this.options.host.dataset.aiobStyleReveal;
    this.unregisterPopup?.();
    this.unregisterPopup = null;
    this.options.host.hidden = true;
  }

  update(): void {
    if (this.disposed) return;
    const { mode } = this.options;
    const appData = this.options.content();
    const nextRoot = renderStitchRuntimeSessionTemplate({
      surfaceId: mode,
      appData
    });
    preserveSessionPanelIcon(this.handle.root, nextRoot);
    this.handle.patchChrome(nextRoot);
    this.updateStatus(appData);
    reconcileExportDestinationRow(this.handle.root, nextRoot);
    const nextList = requireItemList(nextRoot);
    this.items.reconcile(collectItems(nextList, mode));
    prepareSessionItemPreviews(this.handle.root);
    if (mode === 'video') patchAddCaptureCard(this.handle.itemList, nextList);
    this.applyPresentation(nextRoot);
    refreshSessionPanelRecovery(this.options.host.ownerDocument, mode);
    this.notebook?.refresh();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.options.collapse.destroy();
    this.unbindFlush?.();
    this.notebook?.dispose();
    this.unregisterPopup?.();
    this.unregisterPopup = null;
    this.disposePreviewExpansion();
    this.disposeLearningUpdate();
    this.disposeFirstUseGuide();
    this.disposeResize();
    this.disposeEvents();
    this.items.dispose();
    this.handle.dispose();
    this.styleAttachment.dispose();
    this.options.host.remove();
  }

  updateHint(hint: string, count: number, fallback: string): void {
    if (this.disposed) return;
    this.writeStatus(hint, count, fallback);
    refreshSessionPanelRecovery(this.options.host.ownerDocument, this.options.mode);
    this.notebook?.refresh();
  }

  private updateStatus(data: RuntimeSurfaceContent) {
    const { mode } = this.options;
    const count = mode === 'reader' ? data.reader.highlights.length : data.video.captures.length;
    this.writeStatus(data[mode].hint, count, data[mode].labels.subtitle ?? '');
  }

  private writeStatus(hint: string, count: number, fallback: string): void {
    const { mode } = this.options;
    const { status } = this.handle;
    const messages = getContentI18nResource()?.messages ?? RUNTIME_FALLBACK_MESSAGES;
    const normal =
      mode === 'reader'
        ? hint === messages.readerPanelHint
        : hint === messages.videoHintReady ||
          hint === messages.videoPanelHint ||
          (count === 0 && hint === messages.videoHintNoCaptures);
    if (normal) {
      status.dataset.sessionCount = String(count);
      status.textContent = String(count);
      status.dataset.sessionHint = hint;
      status.title = hint;
    } else {
      delete status.dataset.sessionCount;
      delete status.dataset.sessionHint;
      status.removeAttribute('title');
      status.textContent = hint || fallback;
    }
  }

  private applyPresentation(source: HTMLElement): void {
    const collapsed = this.options.collapse.value;
    const expanding = !collapsed && this.handle.sessionModal.classList.contains('is-collapsed');
    this.handle.updateSessionPresentation({
      collapsed,
      expandLabel: source.dataset.expandPanelLabel ?? 'Expand panel',
      collapseLabel: source.dataset.collapsePanelLabel ?? 'Collapse panel'
    });
    if (expanding) applyPersistedPanelDimensions(this.handle.sessionModal);
  }
}

function requireItemList(root: ParentNode): HTMLElement {
  const list = root.querySelector<HTMLElement>('.session-item-list');
  if (!list) throw new Error('Session surface is missing the item list');
  return list;
}

function collectItems(list: HTMLElement, mode: RuntimeSessionSurfaceId): SessionItemTemplate[] {
  return Array.from(list.children).flatMap((element) => {
    if (!(element instanceof HTMLElement)) return [];
    const id = mode === 'reader' ? element.dataset.highlightId : element.dataset.captureId;
    if (mode === 'video' && element.dataset.videoPart)
      return [{ id: 'part:' + element.dataset.videoPart, element }];
    return id ? [{ id: 'item:' + id, element }] : [];
  });
}

function patchAddCaptureCard(currentList: HTMLElement, nextList: HTMLElement): void {
  const current = currentList.querySelector<HTMLElement>('.session-add-capture-card');
  const next = nextList.querySelector<HTMLElement>('.session-add-capture-card');
  if (!current || !next) return;
  // The launcher can hold uncommitted text while a timestamp is being saved.
  const selector = '[data-role="add-note-input"]';
  const field = current.querySelector<HTMLTextAreaElement>(selector);
  const template = next.querySelector<HTMLTextAreaElement>(selector);
  if (field && template) template.value = field.value;
  patchSessionElement(current, next);
}
