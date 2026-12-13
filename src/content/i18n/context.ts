import {
  createDefaultPageI18nController,
  type PageI18nController,
  type I18nBinder,
  type I18nResource,
  formatMessage,
  getMessages,
  resolveLanguage,
  type Messages,
  configureI18nStorage
} from '@i18n';
import { getService } from '../../shared/di';
import { TOKENS } from '../../shared/di/tokens';
import type { PlatformServices } from '../../platform/types';
import { loadSchemaMessagesAsset } from '@i18n/runtime/assets';

type ContentI18nValues = Record<string, string | number | boolean>;

export type ContentI18nTranslator = (
  key: keyof Messages,
  fallback: string,
  values?: ContentI18nValues
) => string;

let controller: PageI18nController | null = null;
let translatorMessages: { language: I18nResource['language']; messages: Messages } | null = null;
let loadTask: Promise<void> | null = null;
let stopLocaleWatch: (() => void) | null = null;
let publishedResource: I18nResource | null = null;
const listeners = new Set<(resource: I18nResource) => void>();

function isActiveController(activeController: PageI18nController, resource: I18nResource): boolean {
  return controller === activeController && activeController.getCurrentResource() === resource;
}

async function refreshTranslatorMessages(
  activeController: PageI18nController,
  resource: I18nResource
): Promise<void> {
  if (translatorMessages?.language === resource.language) {
    return;
  }

  let schemaMessages: Awaited<ReturnType<typeof loadSchemaMessagesAsset>>;
  try {
    schemaMessages = await loadSchemaMessagesAsset(
      resource.language as Parameters<typeof loadSchemaMessagesAsset>[0]
    );
  } catch {
    return;
  }

  if (!isActiveController(activeController, resource)) {
    return;
  }
  translatorMessages = {
    language: resource.language,
    messages: { ...resource.messages, ...schemaMessages }
  };
}

function scheduleLocaleLoad(activeController: PageI18nController, language?: string): void {
  if (controller !== activeController) return;
  const resolvedLanguage = language ? resolveLanguage(language) : undefined;
  if (resolvedLanguage && !loadTask && resolvedLanguage === publishedResource?.language) return;
  const load = activeController.load(resolvedLanguage);
  const task = load.then(async () => {
    const resource = activeController.getCurrentResource();
    if (!resource || loadTask !== task) return;
    await refreshTranslatorMessages(activeController, resource);
    if (loadTask !== task || !isActiveController(activeController, resource)) return;

    const languageChanged = publishedResource?.language !== resource.language;
    publishedResource = resource;
    if (!languageChanged) return;
    for (const listener of listeners) {
      try {
        listener(resource);
      } catch (error) {
        console.warn('[ContentI18n] Failed to update a translated surface:', error);
      }
    }
  });
  loadTask = task;
  const clearTask = () => {
    if (loadTask === task) loadTask = null;
  };
  void task.then(clearTask, (error) => {
    console.warn('[ContentI18n] Failed to load language:', error);
    clearTask();
  });
}

export async function ensureContentI18n(root: ParentNode = document): Promise<PageI18nController> {
  if (!controller) {
    const { sync } = getService<PlatformServices>(TOKENS.platformServices).storage;
    configureI18nStorage(sync);
    const pageController = createDefaultPageI18nController();
    controller = pageController;
    scheduleLocaleLoad(pageController);
    const stopLanguageWatch = sync.watchKey<string>('language', (value) => {
      scheduleLocaleLoad(pageController, value);
    });
    const view = root.ownerDocument?.defaultView ?? (root as Document).defaultView;
    const reloadRestoredLocale = (event: PageTransitionEvent) => {
      if (event.persisted) scheduleLocaleLoad(pageController);
    };
    view?.addEventListener('pageshow', reloadRestoredLocale);
    stopLocaleWatch = () => {
      stopLanguageWatch();
      view?.removeEventListener('pageshow', reloadRestoredLocale);
    };
  }

  const activeController = controller;
  const currentResource = activeController.getCurrentResource();
  if (!loadTask) {
    if (currentResource) await refreshTranslatorMessages(activeController, currentResource);
    else scheduleLocaleLoad(activeController);
  }
  while (controller === activeController && loadTask) {
    const pending = loadTask;
    try {
      await pending;
    } catch (error) {
      if (controller === activeController && loadTask === null && !publishedResource) throw error;
    }
  }
  if (controller === activeController && activeController.getCurrentResource()) {
    activeController.mount(root);
  }
  return activeController;
}

export function subscribeContentI18n(listener: (resource: I18nResource) => void): () => void {
  if (publishedResource) listener(publishedResource);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getContentI18nBinder(): I18nBinder | null {
  return controller ? controller.getBinder() : null;
}

export function getContentI18nResource(): I18nResource | null {
  return controller ? controller.getCurrentResource() : null;
}

export function createContentI18nTranslator(
  resource: I18nResource | null
): ContentI18nTranslator | undefined {
  if (!resource) {
    return undefined;
  }
  return (key, fallback, values = {}) => {
    const message =
      translatorMessages?.language === resource.language
        ? translatorMessages.messages[key]
        : resource.get(key);
    const template = typeof message === 'string' && message.length > 0 ? message : fallback;
    return formatMessage(template, values, resource.language);
  };
}

export async function getContentMessages(): Promise<Messages> {
  const resource = getContentI18nResource();
  if (resource) {
    return resource.messages;
  }
  return getMessages();
}

export function disposeContentI18n(): void {
  stopLocaleWatch?.();
  stopLocaleWatch = null;
  loadTask = null;
  publishedResource = null;
  listeners.clear();
  controller?.dispose();
  controller = null;
  translatorMessages = null;
}
