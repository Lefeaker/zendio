// A bare, scripted pagehide is not proof of navigation. Older browsers
// can issue a trusted event without the cache flag.
export function isPageExit(event: { isTrusted: boolean; persisted?: boolean }): boolean {
  return event.persisted === false || (event.persisted === undefined && event.isTrusted);
}

type ContentSessionRegistryState = {
  runtimeInitialized: boolean;
  readerSession: object | null;
  videoSession: object | null;
};

const states = new WeakMap<Document, ContentSessionRegistryState>();

// A second selectAndClaim on the same page can see OWNER_ACTIVE while the
// first request owns the draft but has not registered its session yet.
const pendingRestores = new WeakMap<Document, Promise<void>>();

export function trackDraftRestore(doc: Document, run: Promise<void>): void {
  pendingRestores.set(doc, run);
  const clear = () => {
    if (pendingRestores.get(doc) === run) pendingRestores.delete(doc);
  };
  void run.then(clear, clear);
}

export function pendingDraftRestore(doc: Document): Promise<void> | undefined {
  const run = pendingRestores.get(doc);
  // The lazy module can hand off to a real claim during this wait.
  return run?.then(() => {
    const next = pendingRestores.get(doc);
    if (next !== run) return next;
  });
}

function getState(doc: Document = document): ContentSessionRegistryState {
  let state = states.get(doc);
  if (!state) {
    state = {
      runtimeInitialized: false,
      readerSession: null,
      videoSession: null
    };
    states.set(doc, state);
  }
  return state;
}

function getRoot(doc: Document = document): HTMLElement {
  return doc.documentElement;
}

function setDatasetFlag(root: HTMLElement, key: string, active: boolean): void {
  if (active) {
    root.dataset[key] = 'true';
    return;
  }
  delete root.dataset[key];
}

export function markContentRuntimeInitialized(doc: Document = document): boolean {
  const state = getState(doc);
  if (state.runtimeInitialized) return false;
  const root = getRoot(doc);
  if (root.dataset.aiobContentRuntime) throw new Error('CONTENT_RUNTIME_RELOAD_REQUIRED');
  state.runtimeInitialized = true;
  root.dataset.aiobContentRuntime = 'true';
  return true;
}

export function registerReaderSession(session: object, doc: Document = document): void {
  const state = getState(doc);
  state.readerSession = session;
  setDatasetFlag(getRoot(doc), 'aiobReaderActive', true);
}

export function clearReaderSession(session?: object, doc: Document = document): void {
  const state = getState(doc);
  if (session !== undefined && state.readerSession !== session) {
    return;
  }
  state.readerSession = null;
  setDatasetFlag(getRoot(doc), 'aiobReaderActive', false);
}

export function getReaderSession<T>(doc: Document = document): T | null {
  const state = getState(doc);
  return (state.readerSession as T | null) ?? null;
}

export function isReaderSessionActive(doc: Document = document): boolean {
  const state = getState(doc);
  return state.readerSession !== null || getRoot(doc).dataset.aiobReaderActive === 'true';
}

export function registerVideoSession(session: object, doc: Document = document): void {
  const state = getState(doc);
  state.videoSession = session;
  setDatasetFlag(getRoot(doc), 'aiobVideoActive', true);
}

export function clearVideoSession(session?: object, doc: Document = document): void {
  const state = getState(doc);
  if (session !== undefined && state.videoSession !== session) {
    return;
  }
  state.videoSession = null;
  setDatasetFlag(getRoot(doc), 'aiobVideoActive', false);
}

export function getVideoSession<T>(doc: Document = document): T | null {
  const state = getState(doc);
  return (state.videoSession as T | null) ?? null;
}

export function isVideoSessionActive(doc: Document = document): boolean {
  const state = getState(doc);
  return state.videoSession !== null || getRoot(doc).dataset.aiobVideoActive === 'true';
}

export function __resetContentSessionRegistryForTests(doc: Document = document): void {
  const state = getState(doc);
  pendingRestores.delete(doc);
  state.runtimeInitialized = false;
  state.readerSession = null;
  state.videoSession = null;
  const root = getRoot(doc);
  delete root.dataset.aiobContentRuntime;
  delete root.dataset.aiobReaderActive;
  delete root.dataset.aiobVideoActive;
}
