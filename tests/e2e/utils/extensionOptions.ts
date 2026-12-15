import type { Page } from '@playwright/test';

export const SESSION_DRAFT_STORAGE_PREFIX = 'aiob.sessionDraft';
export const SESSION_DRAFT_INDEX_KEY = `${SESSION_DRAFT_STORAGE_PREFIX}.index.v1`;

type FragmentModifierKey = 'alt' | 'meta' | 'ctrl' | 'shift';

export type StoredOptionsFixture = {
  video: {
    floatingPromptEnabled: boolean;
    promptButtonLabel: string;
    promptShortcut: string;
    commentEditorAutoPause: boolean;
    controlBarScreenshot?: boolean;
  };
  fragmentClipper: {
    useFootnoteFormat: boolean;
    captureContext: boolean;
    contextLength: number;
    contextMode: 'chars' | 'words';
    selectionTriggerMode: 'disabled' | 'direct' | 'modifier';
    selectionModifierKeys: FragmentModifierKey[];
    keyboardShortcutsEnabled: boolean;
  };
  readingSession: {
    exportMode: 'highlights' | 'full';
    highlightTheme: string;
  };
};

export function createOptionsFixture(
  fragment: Partial<StoredOptionsFixture['fragmentClipper']> = {},
  reading: Partial<StoredOptionsFixture['readingSession']> = {}
): StoredOptionsFixture {
  return {
    video: {
      floatingPromptEnabled: true,
      promptButtonLabel: 'Clip video',
      promptShortcut: 'Alt+V',
      commentEditorAutoPause: false
    },
    fragmentClipper: {
      useFootnoteFormat: true,
      captureContext: true,
      contextLength: 200,
      contextMode: 'chars',
      selectionTriggerMode: 'direct',
      selectionModifierKeys: [],
      keyboardShortcutsEnabled: true,
      ...fragment
    },
    readingSession: {
      exportMode: 'highlights',
      highlightTheme: 'gradient',
      ...reading
    }
  };
}

export async function seedOptions(
  extensionPage: Page,
  options: StoredOptionsFixture = createOptionsFixture()
): Promise<void> {
  await extensionPage.evaluate(async (storageKeyPrefix) => {
    const storage = await chrome.storage.local.get(null);
    const keys = Object.keys(storage).filter((key) => key.startsWith(storageKeyPrefix));
    if (keys.length > 0) {
      await chrome.storage.local.remove(keys);
    }
  }, SESSION_DRAFT_STORAGE_PREFIX);
  await extensionPage.evaluate(async (storedOptions) => {
    await chrome.storage.sync.set({ options: storedOptions });
  }, options);
}
