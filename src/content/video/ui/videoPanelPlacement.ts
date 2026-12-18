// Reserve room for the controls at the player's resting position. Using the live
// viewport Y while scrolling can flip the panel across a focused text editor.
function restingTop(button: HTMLElement, top: number, view: Window): number {
  if (!view.scrollY) return top;
  for (let node: HTMLElement | null = button; node; node = node.parentElement) {
    const position = view.getComputedStyle(node).position;
    if (position === 'fixed' || position === 'sticky') return top;
  }
  return top + view.scrollY;
}

// If the controls scroll behind the editor, slide only our own button into
// free space on the same row. Never put it over a host control.
function freeButtonOffset(button: HTMLElement, rect: DOMRect, panel: DOMRect, previous: number) {
  if (rect.top >= panel.bottom || rect.bottom <= panel.top) return 0;
  const doc = button.ownerDocument;
  const original = rect.left - previous;
  const x = Math.floor(panel.left - 8 - rect.width);
  if (x < 8 || original >= panel.right || original + rect.width <= panel.left) return 0;
  const y = rect.top + rect.height / 2;
  if (!doc.elementsFromPoint || y < 0 || y >= doc.documentElement.clientHeight) return 0;
  const controls = 'button, a, input, select, [role="button"], [role="slider"], [tabindex]';
  for (const dx of [2, rect.width / 2, rect.width - 2]) {
    // The video and preview links beneath the controls can also be focusable.
    // Only the topmost hit other than our translated button receives input.
    const hit = doc.elementsFromPoint(x + dx, y).find((node) => !button.contains(node));
    const target = hit?.closest(controls);
    if (target && !target.contains(button) && target.tagName !== 'VIDEO') return 0;
  }
  return x - original;
}

export function bindVideoPanelPlacement(overlay: HTMLElement): () => void {
  const doc = overlay.ownerDocument;
  const view = doc.defaultView;
  const modal = overlay.querySelector<HTMLElement>('.resource-modal');
  if (!view || !modal || !view.requestAnimationFrame) return () => {};

  let frame = 0;
  let offset = 0;
  let button: HTMLElement | null = null;
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);

  function update() {
    frame = 0;
    if (!view || !modal) return;
    const current = doc.querySelector<HTMLElement>('[data-aiob-video-control-bar-button="true"]');
    if (current !== button) {
      if (button) {
        observer?.unobserve(button);
        button.style.removeProperty('translate');
        offset = 0;
      }
      button = current;
      if (button) observer?.observe(button);
    }

    const control = button?.getBoundingClientRect();
    const panel = modal.getBoundingClientRect();
    let inset = 0;
    let top = 0;
    if (
      button &&
      control &&
      control.width > 0 &&
      control.height > 0 &&
      control.right - offset > panel.left &&
      control.left - offset < panel.right
    ) {
      const y = restingTop(button, control.top, view);
      const bottom = y + control.height;
      if (bottom > 0 && y < view.innerHeight) {
        if (
          y < view.innerHeight / 2 ||
          (modal.classList.contains('is-collapsed') &&
            bottom + 8 + panel.height + 72 <= view.innerHeight)
        ) {
          top = Math.ceil(bottom) + 8;
        } else {
          inset = Math.ceil(view.innerHeight - y) + 8;
        }
      }
    }
    overlay.style.setProperty('--aiob-video-control-top', top + 'px');
    overlay.style.setProperty('--aiob-video-control-inset', inset + 'px');
    if (button && control) {
      const next = freeButtonOffset(button, control, modal.getBoundingClientRect(), offset);
      if (next !== offset) {
        offset = next;
        button.style.translate = next ? next + 'px' : '';
      }
    }
  }

  function schedule() {
    if (!frame && view) frame = view.requestAnimationFrame(update);
  }

  observer?.observe(modal);
  view.addEventListener('resize', schedule);
  view.addEventListener('scroll', schedule, true);
  doc.addEventListener('fullscreenchange', schedule);
  doc.addEventListener('aiob-video-control-change', schedule);
  schedule();
  return () => {
    observer?.disconnect();
    view.cancelAnimationFrame(frame);
    button?.style.removeProperty('translate');
    view.removeEventListener('resize', schedule);
    view.removeEventListener('scroll', schedule, true);
    doc.removeEventListener('fullscreenchange', schedule);
    doc.removeEventListener('aiob-video-control-change', schedule);
  };
}
