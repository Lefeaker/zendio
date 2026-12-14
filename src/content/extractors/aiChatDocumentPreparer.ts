import type { PlatformId } from '../../third_party/ai-chat-exporter/types';
import { prepareGrokDocumentForExtraction } from './grokDocumentPreparer';
import { prepareChatGPTDocumentForExtraction } from './chatgptDocumentPreparer';
import type { AIChatImagePreparation } from './aiChatImagePreparation';
import { imageContentSignature } from '../../third_party/ai-chat-exporter/shared/messageImages';
import { aiChatSnapshotSignature } from './aiChatSnapshotSignature';
import { extractionErrors } from '../../shared/errors/extractionErrors';

type AIChatDocumentPreparer = (doc: Document, images?: AIChatImagePreparation) => Promise<Document>;

const DEEPSEEK_PRINTABLE_VIRTUAL_LIST_SELECTOR = '.ds-virtual-list--printable';
const DEEPSEEK_MESSAGE_SELECTOR = '.ds-message';
const DEEPSEEK_ASSISTANT_CONTENT_SELECTOR = '.ds-assistant-message-main-content';
const DEEPSEEK_SCROLL_SETTLE_ATTEMPTS = 6;
const DEEPSEEK_MIN_SCROLL_STEP_PX = 480;

type CollectedMessage = {
  element: HTMLElement;
  key: string;
  stableId: string;
  signature: string;
};

function normalizeMessageText(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function waitForFrame(doc: Document): Promise<void> {
  return new Promise((resolve) => {
    const win = doc.defaultView;
    let frame: number | undefined;
    const finish = () => {
      clearTimeout(timer);
      if (frame !== undefined) win?.cancelAnimationFrame(frame);
      resolve();
    };
    const timer = setTimeout(finish, 100);
    if (win?.requestAnimationFrame) {
      frame = win.requestAnimationFrame(() => {
        frame = win.requestAnimationFrame(finish);
      });
    }
  });
}

function getMountedMessageSignature(container: HTMLElement): string {
  return Array.from(container.querySelectorAll<HTMLElement>(DEEPSEEK_MESSAGE_SELECTOR))
    .map((element) =>
      JSON.stringify([getDeepSeekStableId(element), aiChatSnapshotSignature(element, 'deepseek')])
    )
    .join('\n---\n');
}

async function waitForDeepSeekVirtualListToSettle(container: HTMLElement): Promise<boolean> {
  let previousSignature = '';
  for (let attempt = 0; attempt < DEEPSEEK_SCROLL_SETTLE_ATTEMPTS; attempt++) {
    await waitForFrame(container.ownerDocument);
    const current = getMountedMessageSignature(container);
    if (current && current === previousSignature) return true;
    previousSignature = current;
  }
  return false;
}

function setScrollTop(container: HTMLElement, scrollTop: number): void {
  const EventCtor = container.ownerDocument.defaultView?.Event ?? Event;
  container.scrollTop = scrollTop;
  container.dispatchEvent(new EventCtor('scroll', { bubbles: true }));
}

function findDeepSeekVirtualMessageScroller(doc: Document): HTMLElement | null {
  const candidates = Array.from(
    doc.querySelectorAll<HTMLElement>(DEEPSEEK_PRINTABLE_VIRTUAL_LIST_SELECTOR)
  );

  return (
    candidates.find((candidate) => {
      const hasMessages = Boolean(candidate.querySelector(DEEPSEEK_MESSAGE_SELECTOR));
      const hasScrollableRange = candidate.scrollHeight > Math.max(candidate.clientHeight, 0);
      return hasMessages && hasScrollableRange;
    }) ?? null
  );
}

function getDeepSeekMessageRoleKey(element: HTMLElement): 'assistant' | 'user' {
  return element.querySelector(DEEPSEEK_ASSISTANT_CONTENT_SELECTOR) ? 'assistant' : 'user';
}

function getDeepSeekStableId(element: HTMLElement): string {
  return (
    element.getAttribute('data-message-id') ||
    element.id ||
    element.closest('[data-virtual-list-item-key]')?.getAttribute('data-virtual-list-item-key') ||
    ''
  );
}

function getDeepSeekMessageKey(element: HTMLElement, container: HTMLElement): string {
  const id = getDeepSeekStableId(element);
  if (id) return `${getDeepSeekMessageRoleKey(element)}\u0000${id}`;
  const offset =
    container.clientHeight > 0
      ? Math.round(
          container.scrollTop +
            element.getBoundingClientRect().top -
            container.getBoundingClientRect().top
        )
      : '';
  return `${id || offset}\u0000${getDeepSeekMessageRoleKey(element)}\u0000${normalizeMessageText(element.textContent)}\u0000${imageContentSignature(element)}`;
}

function cloneDeepSeekMessageElement(message: HTMLElement): HTMLElement {
  const clone = message.ownerDocument.createElement(message.tagName.toLowerCase());
  for (const attribute of Array.from(message.attributes)) {
    clone.setAttribute(attribute.name, attribute.value);
  }
  for (const child of Array.from(message.childNodes)) {
    clone.appendChild(child.cloneNode(true));
  }
  return clone;
}

function collectMountedDeepSeekMessages(container: HTMLElement): CollectedMessage[] {
  const messages: CollectedMessage[] = [];
  for (const message of Array.from(
    container.querySelectorAll<HTMLElement>(DEEPSEEK_MESSAGE_SELECTOR)
  )) {
    const text = normalizeMessageText(message.textContent);
    if (!text && !message.querySelector('img, image-query, uploaded-image')) continue;

    messages.push({
      element: message,
      key: getDeepSeekMessageKey(message, container),
      stableId: getDeepSeekStableId(message),
      signature: aiChatSnapshotSignature(message, 'deepseek')
    });
  }
  return messages;
}

// Accept a window only when it matches an existing contiguous range or
// extends a suffix. Prefer the longest overlap for repeated message text.
function overlap(history: CollectedMessage[], window: CollectedMessage[]): number {
  if (!history.length) return 0;
  for (let start = 0; start < history.length; start++) {
    if (history[start].key !== window[0].key) continue;
    const length = Math.min(history.length - start, window.length);
    let index = 1;
    while (index < length && history[start + index].key === window[index].key) index++;
    if (index === length) return length;
  }
  return -1;
}

function mergeDeepSeekMessageWindow(
  collectedMessages: CollectedMessage[],
  windowMessages: CollectedMessage[],
  images?: AIChatImagePreparation
): boolean {
  if (!windowMessages.length) return false;
  for (const message of windowMessages) {
    const previous = message.stableId && collectedMessages.find((item) => item.key === message.key);
    if (previous && previous.signature !== message.signature)
      throw extractionErrors.aiChatPreparationIncomplete({
        type: 'ai_chat',
        platform: 'deepseek',
        messageCount: collectedMessages.length,
        parserDiagnosticCodes: ['deepseek_message_changed']
      });
  }
  const length = overlap(collectedMessages, windowMessages);
  if (length < 0) return false;
  const tail = windowMessages.slice(length);
  if (
    tail.some(
      (message) => message.stableId && collectedMessages.some((item) => item.key === message.key)
    )
  )
    return false;
  for (const message of tail) {
    collectedMessages.push({
      ...message,
      element:
        images?.clone(message.element, 'deepseek-' + collectedMessages.length) ??
        cloneDeepSeekMessageElement(message.element)
    });
  }
  return true;
}

// Virtual lists refine their height as rows are measured. Confirm the actual
// bottom twice and fail closed if the page keeps extending or stops scrolling.
async function scanWindows(
  container: HTMLElement,
  visit: (position: number) => Promise<void>,
  fail: () => never
) {
  let position = 0;
  let bottom = -1;
  for (let n = 0; n < 1024; n++) {
    await visit(position);
    const height = Math.max(container.clientHeight, 1);
    const end = Math.max(0, container.scrollHeight - height);
    const actual = container.scrollTop;
    if (actual >= end - 1) {
      if (bottom === end) return;
      bottom = end;
      position = end;
    } else {
      bottom = -1;
      const next = Math.min(
        end,
        actual + Math.max(Math.floor(height * 0.8), DEEPSEEK_MIN_SCROLL_STEP_PX)
      );
      if (next <= position) fail();
      position = next;
    }
  }
  fail();
}

function createHydratedDeepSeekDocument(
  sourceDoc: Document,
  messages: CollectedMessage[]
): Document {
  const hydratedDoc = sourceDoc.implementation.createHTMLDocument(sourceDoc.title);
  hydratedDoc.documentElement.lang = sourceDoc.documentElement.lang;

  const main = hydratedDoc.createElement('main');
  const list = hydratedDoc.createElement('div');
  list.className = 'ds-virtual-list-visible-items';

  for (const message of messages) {
    list.appendChild(hydratedDoc.importNode(message.element, true));
  }

  main.appendChild(list);
  hydratedDoc.body.appendChild(main);

  return hydratedDoc;
}

async function prepareDeepSeekDocumentForExtraction(
  doc: Document,
  images?: AIChatImagePreparation
): Promise<Document> {
  const scroller = findDeepSeekVirtualMessageScroller(doc);
  if (!scroller) return doc;

  const originalScrollTop = scroller.scrollTop;
  const messages: CollectedMessage[] = [];
  const sourceUrl = doc.URL;
  const stillCurrent = () =>
    doc.URL === sourceUrl &&
    scroller.isConnected &&
    findDeepSeekVirtualMessageScroller(doc) === scroller;
  const assertCurrent = () => {
    if (!stillCurrent())
      throw extractionErrors.aiChatPreparationIncomplete({
        type: 'ai_chat',
        platform: 'deepseek',
        messageCount: messages.length,
        parserDiagnosticCodes: ['deepseek_conversation_changed']
      });
    images?.assertCurrent();
  };

  const incomplete = (code: string) =>
    extractionErrors.aiChatPreparationIncomplete({
      type: 'ai_chat',
      platform: 'deepseek',
      messageCount: messages.length,
      parserDiagnosticCodes: [code]
    });
  // Retry a disconnected window at a smaller stride before declaring a gap.
  let lastPosition = 0;
  const visit = async (position: number, depth = 0): Promise<void> => {
    assertCurrent();
    setScrollTop(scroller, position);
    const stable = await waitForDeepSeekVirtualListToSettle(scroller);
    assertCurrent();
    if (!stable) throw incomplete('deepseek_window_unstable');
    if (!mergeDeepSeekMessageWindow(messages, collectMountedDeepSeekMessages(scroller), images)) {
      const middle = Math.floor((lastPosition + position) / 2);
      if (depth >= 3 || middle <= lastPosition) throw incomplete('deepseek_history_gap');
      await visit(middle, depth + 1);
      await visit(position, depth + 1);
      return;
    }
    lastPosition = position;
    await images?.flush();
    assertCurrent();
  };
  try {
    await scanWindows(scroller, visit, () => {
      throw incomplete('deepseek_window_unstable');
    });
  } finally {
    if (stillCurrent()) {
      setScrollTop(scroller, originalScrollTop);
      await waitForDeepSeekVirtualListToSettle(scroller);
      assertCurrent();
    }
  }

  return createHydratedDeepSeekDocument(doc, messages);
}

export const AI_CHAT_DOCUMENT_PREPARERS: Partial<Record<PlatformId, AIChatDocumentPreparer>> = {
  deepseek: prepareDeepSeekDocumentForExtraction,
  chatgpt: prepareChatGPTDocumentForExtraction,
  grok: prepareGrokDocumentForExtraction
};

export async function prepareAIChatDocumentForExtraction(
  platform: PlatformId,
  doc: Document,
  images?: AIChatImagePreparation
): Promise<Document> {
  return AI_CHAT_DOCUMENT_PREPARERS[platform]?.(doc, images) ?? doc;
}
