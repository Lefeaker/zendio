import { cleanupUIElements } from '../../third_party/ai-chat-exporter/shared/dom';
import { chatGPTContentSignature } from '../../third_party/ai-chat-exporter/shared/chatgptCodeBlocks';
import { imageContentSignature } from '../../third_party/ai-chat-exporter/shared/messageImages';
import {
  messageLinkBase,
  messageLinkDestinations,
  resolveMessageLink
} from '../../third_party/ai-chat-exporter/shared/messageLinks';

/** Resolve the snapshot's links before another document adopts its nodes. */
export function cloneAIChatSnapshot<T extends Node & ParentNode>(root: T, sourceUrl: string): T {
  const base = messageLinkBase(root, sourceUrl);
  const clone = root.cloneNode(true) as T;
  for (const link of Array.from(clone.querySelectorAll('a[href]'))) {
    const href = link.getAttribute('href') ?? '';
    const destination = resolveMessageLink(href, base);
    if (destination !== href) link.setAttribute('href', destination);
  }
  return clone;
}

/** Snapshot guards observe content, excluding controls that parsers discard. */
export function aiChatSnapshotSignature(
  root: Node & ParentNode,
  platform: string,
  images = imageContentSignature(root),
  sourceUrl = root.baseURI
): string {
  const content = root.nodeType === 9 ? (root as Document).body : (root as HTMLElement);
  if (platform === 'chatgpt')
    return `${chatGPTContentSignature(content, sourceUrl)}\u0000${images}`;
  const clone = content.cloneNode(true) as HTMLElement;
  if (platform === 'grok')
    clone
      .querySelectorAll('[data-no-copy="true"], .thinking-container')
      .forEach((node) => node.remove());
  cleanupUIElements(clone);
  const links = messageLinkDestinations(
    clone,
    messageLinkBase(content, sourceUrl),
    (link) =>
      platform !== 'deepseek' ||
      !link.closest('[class*="cite"], [class*="toolbar"], [class*="action"], svg')
  );
  return `${clone.textContent ?? ''}\u0000${JSON.stringify(links)}\u0000${images}`;
}
