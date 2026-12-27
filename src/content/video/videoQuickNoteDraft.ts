import { detectVideoIdentity } from './utils';

// Keep unsent text across popover dismissal and same-document navigation.
interface QuickNoteDraft {
  text: string;
  saving: boolean;
  revision: number;
  editor?: HTMLInputElement;
}
const pendingNotes = new WeakMap<Document, Map<string, QuickNoteDraft>>();

function noteOwner(url: string) {
  const { storageKey } = detectVideoIdentity(url);
  return storageKey ? new URL(url).origin + '/' + storageKey : url;
}

interface QuickNoteActions {
  getUrl(): string;
  blockReason(): string | undefined;
  save(comment: string): boolean | PromiseLike<boolean>;
  close(reason: 'owner-removal' | 'submit'): void;
}

export function bindQuickNoteDraft(noteInput: HTMLInputElement, options: QuickNoteActions) {
  const doc = noteInput.ownerDocument;
  // A player and its button may survive several SPA navigations.
  const owner = noteOwner(options.getUrl());
  const drafts = pendingNotes.get(doc) ?? new Map<string, QuickNoteDraft>();
  pendingNotes.set(doc, drafts);
  const draft: QuickNoteDraft = drafts.get(owner) ?? { text: '', saving: false, revision: 0 };
  drafts.set(owner, draft);
  const discardEmptyDraft = () => {
    if (!draft.editor && !draft.saving && !draft.text && drafts.get(owner) === draft)
      drafts.delete(owner);
  };
  const navigation = new AbortController();
  draft.editor = noteInput;
  noteInput.value = draft.text;
  noteInput.addEventListener('input', () => {
    draft.revision++;
  });
  function checkOwner() {
    if (noteOwner(options.getUrl()) === owner) return true;
    options.close('owner-removal');
    return false;
  }

  const view = doc.defaultView as (Window & { navigation?: EventTarget }) | null;
  const { signal } = navigation;
  view?.navigation?.addEventListener('currententrychange', checkOwner, { signal });
  view?.addEventListener('popstate', checkOwner, { signal });
  doc.addEventListener('yt-navigate-finish', checkOwner, { signal });
  doc.addEventListener('loadstart', checkOwner, { signal, capture: true });

  async function submitNote(): Promise<void> {
    if (signal.aborted || !checkOwner() || draft.saving) return;
    const reason = options.blockReason();
    if (reason) {
      noteInput.setCustomValidity(reason);
      noteInput.reportValidity();
      noteInput.setCustomValidity('');
      return;
    }
    const submitted = noteInput.value;
    const revision = draft.revision;
    draft.saving = true;
    try {
      const result = options.save(submitted.trim());
      const saved = typeof result === 'boolean' ? result : await result;
      if (
        !saved ||
        draft.revision !== revision ||
        (draft.editor?.value ?? draft.text) !== submitted
      )
        return;
      if (draft.editor === noteInput) options.close('submit');
      else {
        draft.text = '';
        if (draft.editor) draft.editor.value = '';
      }
    } catch (error) {
      console.warn('[VideoControlBarButton] Primary action failed:', error);
    } finally {
      draft.saving = false;
      discardEmptyDraft();
    }
  }

  noteInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.repeat) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void submitNote();
  });

  return {
    submit: submitNote,
    close(submitted: boolean) {
      navigation.abort();
      draft.text = submitted ? '' : noteInput.value;
      delete draft.editor;
      discardEmptyDraft();
    }
  };
}
