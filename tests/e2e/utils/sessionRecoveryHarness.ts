import { createOptionsFixture, seedOptions } from './extensionOptions';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import type { MessageListenerResult } from '../../../src/platform/interfaces/messaging';
import { findCurrentTabId, injectContentRuntime } from './contentRuntime';

export async function prepareRecoverySession({
  extensionPage,
  context
}: {
  extensionPage: Page;
  context: BrowserContext;
}) {
  const cdp = await context.newCDPSession(extensionPage);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  await cdp.detach();
  await seedOptions(
    extensionPage,
    createOptionsFixture({ selectionTriggerMode: 'modifier', selectionModifierKeys: ['shift'] })
  );
  await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'en' }));
}

export type RecoveryDraft = {
  key: string;
  record: {
    revision: number;
    status: string;
    lease?: { leaseId: string; leaseExpiresAt: number };
    payload: object;
  };
};

export async function recoveryDrafts(
  extensionPage: Page,
  pageUrl: string
): Promise<RecoveryDraft[]> {
  return extensionPage.evaluate(async (url) => {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all).flatMap(([key, value]) => {
      if (
        !key.startsWith('aiob.sessionDraft.v1.') ||
        !value ||
        typeof value !== 'object' ||
        !('pageUrl' in value) ||
        value.pageUrl !== url ||
        !('revision' in value) ||
        typeof value.revision !== 'number' ||
        !('status' in value) ||
        typeof value.status !== 'string' ||
        !('payload' in value) ||
        !value.payload ||
        typeof value.payload !== 'object'
      )
        return [];
      const lease = 'lease' in value ? value.lease : undefined;
      const validLease =
        lease &&
        typeof lease === 'object' &&
        'leaseId' in lease &&
        typeof lease.leaseId === 'string' &&
        'leaseExpiresAt' in lease &&
        typeof lease.leaseExpiresAt === 'number'
          ? { leaseId: lease.leaseId, leaseExpiresAt: lease.leaseExpiresAt }
          : undefined;
      return [
        {
          key,
          record: {
            revision: value.revision,
            status: value.status,
            payload: value.payload,
            ...(validLease ? { lease: validLease } : {})
          }
        }
      ];
    });
  }, pageUrl);
}

export async function openRecoveryArticle(page: Page, url: string) {
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html lang="en"><head><title>Session recovery article</title></head><body><main><h1>Recovery</h1><p id="selection">A durable highlight survives a disconnected extension and a delayed reply.</p></main></body></html>'
    })
  );
  await page.goto(url);
}

export async function openRecoveryReader(
  page: Page,
  extensionPage: Page,
  url: string,
  holdInitialSave: boolean | 'pending' = false
): Promise<number> {
  await openRecoveryArticle(page, url);
  const tabId = await findCurrentTabId(extensionPage, url);
  await injectContentRuntime(extensionPage, tabId);
  await page.evaluate(() => {
    const range = document.createRange();
    const text = document.querySelector('#selection');
    if (!text) throw new Error('Selection fixture missing');
    range.selectNodeContents(text);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await expect
    .poll(async () =>
      extensionPage.evaluate(async (id) => {
        try {
          await chrome.tabs.sendMessage(id, { action: 'clipSelection' });
          return true;
        } catch {
          return false;
        }
      }, tabId)
    )
    .toBe(true);
  if (holdInitialSave)
    await interceptRecoveryReply(
      extensionPage,
      tabId,
      'save',
      holdInitialSave === 'pending' ? 'pending' : 'delay'
    );
  await page.locator('[data-action-id="reader"]').click();
  await expect(page.locator('#aiob-reader-panel')).toHaveCount(1);
  if (holdInitialSave !== 'pending')
    await expect.poll(async () => (await recoveryDrafts(extensionPage, url)).length).toBe(1);
  return tabId;
}

export async function durableNote(page: Page, extensionPage: Page, value: string): Promise<void> {
  await page.locator('[data-highlight-input]').first().fill(value);
  await expect
    .poll(async () => JSON.stringify(await recoveryDrafts(extensionPage, page.url())))
    .toContain(value);
}

/** Interrupt one write before dispatch, in storage or after commit, and expose the stage to the test. */
export async function interceptRecoveryReply(
  extensionPage: Page,
  tabId: number,
  operation: string,
  mode: 'lose' | 'delay' | 'offline' | 'pending' | 'storage'
): Promise<void> {
  if (mode === 'storage') {
    const worker = extensionPage
      .context()
      .serviceWorkers()
      .find((item) => item.url().endsWith('/background/index.js'));
    if (!worker) throw new Error('No draft service worker');
    await worker.evaluate(() => {
      const area = chrome.storage.local;
      const original = area.set.bind(area);
      let armed = true;
      Object.defineProperty(area, 'set', {
        configurable: true,
        value: (items: Record<string, object>, callback?: () => void) => {
          if (armed && Object.keys(items).some((key) => key.startsWith('aiob.sessionDraft.v1.'))) {
            armed = false;
            throw Error('Injected single draft storage failure');
          }
          return callback ? original(items, callback) : original(items);
        }
      });
    });
  }
  await extensionPage.evaluate(
    async ({ id, operation: target, mode: faultMode }) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        args: [target, faultMode],
        func: (targetOperation, kind) => {
          const original = chrome.runtime.sendMessage.bind(chrome.runtime);
          const state: { armed: boolean; release?: () => void } = { armed: true };
          const nativeSend = (message: object, callback: (reply: MessageListenerResult) => void) =>
            original(message, callback);
          const wrapped = (
            message: { type?: string; operation?: string; request?: { operation?: string } },
            callback: (reply: MessageListenerResult) => void
          ) => {
            if (
              state.armed &&
              message.request?.operation === targetOperation &&
              (kind === 'offline' || kind === 'pending')
            ) {
              state.armed = false;
              document.documentElement.dataset.recoveryFault = kind;
              if (kind === 'offline') queueMicrotask(() => callback(undefined));
              return;
            }
            nativeSend(message, (reply) => {
              const error = chrome.runtime.lastError;
              if (
                error ||
                !state.armed ||
                ((message.request?.operation ?? message.type) !== targetOperation &&
                  message.type + ':' + message.operation !== targetOperation)
              ) {
                callback(reply);
                return;
              }
              state.armed = false;
              if (kind === 'storage') {
                if (
                  reply &&
                  typeof reply === 'object' &&
                  'code' in reply &&
                  reply.code === 'STORAGE_FAILURE'
                )
                  document.documentElement.dataset.recoveryFault = 'STORAGE_FAILURE';
                callback(reply);
                return;
              }
              document.documentElement.dataset.recoveryFault = targetOperation;
              if (kind === 'lose') callback(undefined);
              else
                state.release = () => {
                  callback(reply);
                  delete state.release;
                };
            });
          };
          Object.defineProperty(chrome.runtime, 'sendMessage', {
            value: wrapped,
            configurable: true
          });
          const release = () => state.release?.();
          document.addEventListener('test:release-recovery-reply', release);
        }
      });
    },
    { id: tabId, operation, mode }
  );
}

export async function releaseRecoveryReply(extensionPage: Page, tabId: number): Promise<void> {
  await extensionPage.evaluate(async (id) => {
    await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => {
        document.dispatchEvent(new Event('test:release-recovery-reply'));
      }
    });
  }, tabId);
}
