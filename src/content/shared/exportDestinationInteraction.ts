export function getActiveElement(row: HTMLElement): Element | null {
  const root = row.getRootNode();
  return root instanceof Document || root instanceof ShadowRoot ? root.activeElement : null;
}
export function captureInteraction(row: HTMLElement) {
  const details = row.querySelector<HTMLDetailsElement>('.export-destination-menu');
  const summary = details?.querySelector<HTMLElement>('.export-destination-summary');
  if (!details || !summary) return null;
  const active = getActiveElement(row);
  const focusedOption =
    active instanceof HTMLButtonElement &&
    row.contains(active) &&
    active.classList.contains('export-destination-option')
      ? active
      : null;
  return {
    details,
    summary,
    focusedOption,
    focusedByKeyboard: focusedOption?.matches(':focus-visible') ?? false
  };
}
