import { OFFSCREEN_ROUTING, isUrlBatch, runUrlWorker } from '../platform/shared/vaultUrlWorker';
import { isObjectRecord } from '../shared/guards/object';
import {
  deserializeLocalVaultContent,
  isTrustedLocalVaultOffscreenSender,
  parseLocalVaultMessage,
  LOCAL_VAULT_CANCEL_WRITE_MESSAGE,
  type LocalVaultWriteControl
} from '../platform/chrome/localVaultOffscreenMessages';
import { REST_WRITE_TIMEOUT_MS } from '../shared/interfaces/restClient';
import { RequestInterruptedError } from '../shared/utils/requestDeadline';
import { writeLocalVaultFile } from '../platform/chrome/localVaultCore';

const runtime = (globalThis as unknown as { chrome?: typeof chrome }).chrome?.runtime;
const UNTRUSTED_LOCAL_VAULT_SENDER_ERROR = 'Untrusted local vault write sender.';

function getExtensionOrigin(): string | undefined {
  try {
    return runtime?.getURL('');
  } catch {
    return undefined;
  }
}

// Ephemeral transport controls only; no write replay or durable export state.
const active = new Map<
  string,
  { controller: AbortController; timer: ReturnType<typeof setTimeout> }
>();
function controlFor(control: LocalVaultWriteControl) {
  const previous = active.get(control.requestId);
  if (previous) return previous;
  const controller = new AbortController();
  const timer = setTimeout(
    () => {
      controller.abort(new RequestInterruptedError(true));
      active.delete(control.requestId);
    },
    Math.max(0, Math.min(control.deadlineAt - Date.now(), REST_WRITE_TIMEOUT_MS))
  );
  const entry = { controller, timer };
  active.set(control.requestId, entry);
  return entry;
}

runtime?.onMessage.addListener((rawMessage: unknown, sender, sendResponse) => {
  if (isObjectRecord(rawMessage) && rawMessage.type === OFFSCREEN_ROUTING) {
    if (
      !isTrustedLocalVaultOffscreenSender(sender, runtime.id, getExtensionOrigin()) ||
      !isUrlBatch(rawMessage)
    )
      return false;
    void runUrlWorker(runtime.getURL('vault-url-worker.js'), rawMessage).then(sendResponse, () =>
      sendResponse(null)
    );
    return true;
  }
  const message = parseLocalVaultMessage(rawMessage);
  if (!message) {
    return false;
  }

  if (!isTrustedLocalVaultOffscreenSender(sender, runtime?.id, getExtensionOrigin())) {
    sendResponse({ ok: false, error: UNTRUSTED_LOCAL_VAULT_SENDER_ERROR });
    return true;
  }

  if (message.type === LOCAL_VAULT_CANCEL_WRITE_MESSAGE) {
    // Remember an early cancellation until its deadline, even if delivery precedes the write.
    controlFor(message).controller.abort(new RequestInterruptedError(false));
    sendResponse({ ok: true });
    return false;
  }
  const control = message.control;
  const entry = control ? controlFor(control) : undefined;
  void (async () => {
    try {
      entry?.controller.signal.throwIfAborted();
      if (control && Date.now() >= control.deadlineAt) throw new RequestInterruptedError(true);
      const filePath = await writeLocalVaultFile({
        contentType: message.contentType,
        folderId: message.folderId,
        filePath: message.filePath,
        content: deserializeLocalVaultContent(message.content),
        ...(control && entry
          ? { deadlineAt: control.deadlineAt, signal: entry.controller.signal }
          : {})
      });
      sendResponse({ ok: true, ...(filePath ? { filePath } : {}) });
    } catch (error) {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof RequestInterruptedError
          ? { interrupted: error.timedOut ? 'timeout' : 'cancelled' }
          : {})
      });
    } finally {
      if (control && entry) {
        clearTimeout(entry.timer);
        if (active.get(control.requestId) === entry) active.delete(control.requestId);
      }
    }
  })();

  return true;
});
