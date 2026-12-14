import { connectionGuideKeys } from '../shared/settingsGuide';
import { DEFAULT_RUNTIME_MESSAGES } from '@i18n';
import type { Messages } from '@i18n/messages';
import type { BrowserTarget } from '../platform/interfaces/runtime';

function resolveRuntimeMessage(
  messages: Partial<Messages> | null | undefined,
  key: keyof Messages
): string {
  const raw = messages?.[key] ?? DEFAULT_RUNTIME_MESSAGES[key];
  return typeof raw === 'string' ? raw : '';
}

export function applyOnboardingConnectionGuideCopy(
  doc: Document,
  browserTarget: BrowserTarget,
  messages: Partial<Messages> | null | undefined,
  localFolderSupported = true
): void {
  const guideKeys = connectionGuideKeys(browserTarget === 'firefox', localFolderSupported);
  const title = doc.querySelector<HTMLElement>('[data-onboarding-step1-title]');
  const description = doc.querySelector<HTMLElement>('[data-onboarding-step1-description]');
  title?.replaceChildren(doc.createTextNode(resolveRuntimeMessage(messages, guideKeys.title)));
  description?.replaceChildren(
    doc.createTextNode(resolveRuntimeMessage(messages, guideKeys.description))
  );

  guideKeys.details.forEach((key, index) => {
    const item = doc.querySelector<HTMLElement>(
      `[data-onboarding-step1-detail="${String(index + 1)}"]`
    );
    item?.replaceChildren(doc.createTextNode(resolveRuntimeMessage(messages, key)));
  });
}
