import { onTestFinished, vi } from 'vitest';

// JSDOM always dispatches script events as untrusted. Give just the nominated
// call to each production listener a native-event view. Registration, capture
// ordering, removal and all unrelated dispatches stay with the real Window.
export function observePageTransitions() {
  const target: EventTarget = window;
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  const wrapped = new Map<EventListener, EventListener>();
  let native: Event | undefined;
  const transition = (type: string) => type === 'pagehide' || type === 'pageshow';
  const onAdd = vi
    .spyOn(target, 'addEventListener')
    .mockImplementation((type, listener, options) => {
      if (!transition(type) || typeof listener !== 'function') return add(type, listener, options);
      const forward: EventListener =
        wrapped.get(listener) ??
        ((event) => {
          const input: Event =
            event === native
              ? new Proxy(event, {
                  get: (source, key): unknown =>
                    key === 'isTrusted' ? true : Reflect.get(source, key, source)
                })
              : event;
          listener.call(target, input);
        });
      wrapped.set(listener, forward);
      add(type, forward, options);
    });
  const onRemove = vi
    .spyOn(target, 'removeEventListener')
    .mockImplementation((type, listener, options) => {
      const forward =
        transition(type) && typeof listener === 'function' ? wrapped.get(listener) : undefined;
      remove(type, forward ?? listener, options);
    });
  onTestFinished(() => {
    onAdd.mockRestore();
    onRemove.mockRestore();
    for (const listener of wrapped.values())
      for (const type of ['pagehide', 'pageshow']) {
        remove(type, listener, true);
        remove(type, listener, false);
      }
  });
  return (type: 'pagehide' | 'pageshow', persisted?: boolean) => {
    native =
      persisted === undefined ? new Event(type) : new PageTransitionEvent(type, { persisted });
    try {
      target.dispatchEvent(native);
    } finally {
      native = undefined;
    }
  };
}
