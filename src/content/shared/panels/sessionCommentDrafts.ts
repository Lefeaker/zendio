export type SessionCommentField = HTMLInputElement | HTMLTextAreaElement;
export interface SessionCommentDraftItem {
  id: string;
  comment: string;
}

export type SessionCommentDraftSnapshot = Record<string, string>;

export type SessionCommentDraftedItem<T extends SessionCommentDraftItem> = T & {
  draft?: string;
};

export type SessionCommentDraftKeyboardEvent = Pick<
  KeyboardEvent,
  'key' | 'isComposing' | 'preventDefault'
> &
  Partial<Pick<KeyboardEvent, 'shiftKey' | 'repeat'>>;

function isSessionCommentDraftMap(
  drafts: SessionCommentDraftSnapshot | ReadonlyMap<string, string>
): drafts is ReadonlyMap<string, string> {
  return 'entries' in drafts && typeof drafts.entries === 'function';
}

interface SessionCommentDraftControllerOptions<T extends SessionCommentDraftItem> {
  datasetKey: string;
  inputSelector: string;
  getItems: () => T[];
  getRoot: () => ParentNode | null;
  submitDraft: (id: string, draft: string) => void | Promise<void>;
  onChange?: (drafts: SessionCommentDraftSnapshot) => void;
}

function indexComments(items: SessionCommentDraftItem[]): Map<string, string> {
  const comments = new Map<string, string>();
  for (const { id, comment } of items) {
    // Match findCanonicalComment's first match, even for duplicate IDs.
    if (!comments.has(id)) comments.set(id, comment);
  }
  return comments;
}

interface PendingEdit {
  submitted: string;
  latest?: string;
}

function intendedText(edit: PendingEdit, canonical: string): string {
  return edit.latest ?? (edit.submitted.trim() === canonical ? canonical : edit.submitted);
}

export class SessionCommentDraftStore {
  private readonly drafts = new Map<string, string>();

  get(id: string): string | undefined {
    return this.drafts.get(id);
  }

  hasDrafts(): boolean {
    return this.drafts.size > 0;
  }

  set(id: string, draft: string, canonicalComment: string): boolean {
    if (draft === canonicalComment) return this.drafts.delete(id);
    const previous = this.drafts.get(id);
    this.drafts.set(id, draft);
    return previous !== draft;
  }

  clear(id: string | null | undefined): boolean {
    return Boolean(id && this.drafts.delete(id));
  }

  clearIfCurrent(id: string | null | undefined, expectedDraft: string): boolean {
    return Boolean(id && this.drafts.get(id) === expectedDraft && this.drafts.delete(id));
  }

  reconcile(
    items: SessionCommentDraftItem[],
    pending: Map<string, PendingEdit> = new Map()
  ): boolean {
    if (!this.hasDrafts() && !pending.size) return false;
    const commentsById = indexComments(items);
    let changed = false;
    for (const [id, edit] of pending) {
      const comment = commentsById.get(id);
      if (comment === undefined) pending.delete(id);
      else changed = this.set(id, intendedText(edit, comment), comment) || changed;
    }
    for (const [id, draft] of this.drafts) {
      const comment = commentsById.get(id);
      if (comment === undefined || draft === comment) {
        changed = this.drafts.delete(id) || changed;
      }
    }
    return changed;
  }

  snapshot(): SessionCommentDraftSnapshot {
    return Object.fromEntries(this.drafts.entries());
  }

  hydrate(drafts: SessionCommentDraftSnapshot | ReadonlyMap<string, string>): boolean {
    const previous = this.snapshot();
    const entries = isSessionCommentDraftMap(drafts) ? drafts.entries() : Object.entries(drafts);
    this.drafts.clear();
    for (const [id, draft] of entries) if (id) this.drafts.set(id, draft);
    return JSON.stringify(previous) !== JSON.stringify(this.snapshot());
  }
}

export class SessionCommentDraftController<T extends SessionCommentDraftItem> {
  private readonly store = new SessionCommentDraftStore();
  // A diff can disappear at any intermediate commit. Keep the actual input
  // until the newest submit on this row settles, even when the value is empty.
  private readonly pending = new Map<string, PendingEdit>();

  constructor(private readonly options: SessionCommentDraftControllerOptions<T>) {}

  remember(id: string, value: string, options: { notify?: boolean } = {}): void {
    const edit = this.pending.get(id);
    if (edit) edit.latest = value;
    if (this.store.set(id, value, this.findCanonicalComment(id)) && options.notify !== false)
      this.notifyChange();
  }

  clear(id: string | null | undefined, options: { notify?: boolean } = {}): void {
    if (id) this.pending.delete(id);
    if (this.store.clear(id) && options.notify !== false) this.notifyChange();
  }

  restore(id: string, draft: string | undefined, options: { notify?: boolean } = {}): void {
    // A programmatic commit or rollback cannot clear later keyboard input.
    const edit = this.pending.get(id);
    const canonical = this.findCanonicalComment(id);
    const latest = edit ? intendedText(edit, canonical) : draft;
    const changed =
      latest === undefined ? this.store.clear(id) : this.store.set(id, latest, canonical);
    if (changed && options.notify !== false) this.notifyChange();
  }

  reconcile(items: T[]): void {
    if (this.store.reconcile(items, this.pending)) this.notifyChange();
  }

  withDraft(item: T): SessionCommentDraftedItem<T> {
    const draft = this.store.get(item.id);
    return draft === undefined ? item : { ...item, draft };
  }

  snapshot(): SessionCommentDraftSnapshot {
    this.captureRenderedInputs();
    return this.store.snapshot();
  }

  hydrate(drafts: SessionCommentDraftSnapshot | ReadonlyMap<string, string>): void {
    this.store.hydrate(drafts);
    if (this.pending.size) this.store.reconcile(this.options.getItems(), this.pending);
  }

  handleInput(input: SessionCommentField, id: string): void {
    this.remember(id, input.value);
  }

  handleKeydown(
    event: SessionCommentDraftKeyboardEvent,
    input: SessionCommentField,
    id: string
  ): void {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey) return;
    event.preventDefault();
    if (event.repeat) return;
    this.observeAsync(this.submit(id, input.value));
  }

  captureRenderedInputs(): ReadonlyMap<string, string> | undefined {
    let comments: Map<string, string> | undefined;
    this.options
      .getRoot()
      ?.querySelectorAll<SessionCommentField>(this.options.inputSelector)
      .forEach((input) => {
        if (input.parentElement?.closest('.session-item-list[hidden]')) return;
        const id = input.dataset[this.options.datasetKey];
        if (id) {
          comments ??= indexComments(this.options.getItems());
          const canonical = comments.get(id) ?? '';
          // Legacy hosts may still supply an input. Textareas preserve hard breaks.
          const value = this.store.get(id) ?? canonical;
          if (
            input.tagName === 'INPUT' &&
            /[\r\n]/u.test(value) &&
            value.replace(/[\r\n]/gu, '') === input.value
          )
            return;
          this.store.set(id, input.value, canonical);
        }
      });
    return comments;
  }

  async submit(id: string, value: string): Promise<void> {
    const edit = { submitted: value };
    this.pending.set(id, edit);
    this.store.set(id, value, this.findCanonicalComment(id));
    try {
      await this.options.submitDraft(id, value);
    } finally {
      if (this.pending.get(id) === edit) this.pending.delete(id);
    }
  }

  runAfterFlush(action: () => void | Promise<void>): Promise<void> {
    const comments = this.captureRenderedInputs();
    const task = (async () => {
      if (this.store.hasDrafts()) {
        await this.flush(comments ?? indexComments(this.options.getItems()));
      }
      await action();
    })();
    this.observeAsync(task);
    return task;
  }

  private async flush(comments: ReadonlyMap<string, string>): Promise<void> {
    const pending = Object.entries(this.store.snapshot()).filter(([id]) => comments.has(id));
    let changed = false;
    for (const [id, draft] of pending) {
      await this.options.submitDraft(id, draft);
      changed = this.store.clearIfCurrent(id, draft) || changed;
    }
    if (changed) this.notifyChange();
  }

  private findCanonicalComment(id: string): string {
    return this.options.getItems().find((item) => item.id === id)?.comment ?? '';
  }

  private observeAsync(task: Promise<void>): void {
    void task.catch((error) => {
      console.warn('[SessionCommentDrafts] Failed to submit session comment draft:', error);
    });
  }

  private notifyChange(): void {
    this.options.onChange?.(this.store.snapshot());
  }
}
