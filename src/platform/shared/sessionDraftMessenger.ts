import type { RuntimeMessageSender } from '../interfaces/runtime';

let runtimeMessageSender: RuntimeMessageSender | null = null;
export function configureSessionDraftRuntimeMessenger(sender: RuntimeMessageSender | null): void {
  runtimeMessageSender = sender;
}

export function getSessionDraftRuntimeMessenger(): RuntimeMessageSender | null {
  if (runtimeMessageSender) return runtimeMessageSender;
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function')
    return null;
  return <Result = unknown>(message: unknown) =>
    chrome.runtime.sendMessage(message) as Promise<Result>;
}
