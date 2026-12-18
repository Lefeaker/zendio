// Player controls can move independently of the viewport (scroll, theater mode,
// or remount). Reserve just the space needed for the actual quick-note button.
export function bindVideoPanelPlacement(overlay: HTMLElement): () => void {
  const doc = overlay.ownerDocument;
  const view = doc.defaultView;
  const modal = overlay.querySelector<HTMLElement>('.resource-modal');
  if (!view || !modal || !view.requestAnimationFrame) return () => {};

  let frame = 0;
  let button: HTMLElement | null = null;
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);

  function update() {
    frame = 0;
    if (!view || !modal) return;
    const current = doc.querySelector<HTMLElement>('[data-aiob-video-control-bar-button="true"]');
    if (current !== button) {
      if (button) observer?.unobserve(button);
      button = current;
      if (button) observer?.observe(button);
    }

    const control = button?.getBoundingClientRect();
    const panel = modal.getBoundingClientRect();
    let inset = 0;
    let top = 0;
    if (
      control &&
      control.width > 0 &&
      control.height > 0 &&
      control.right > panel.left &&
      control.left < panel.right &&
      control.bottom > 0 &&
      control.top < view.innerHeight
    ) {
      // A scrolled player can sit above a tall, manually resized panel.
      // In that case keep the bottom anchor and limit height from the top.
      if (
        control.top < view.innerHeight / 2 ||
        (modal.classList.contains('is-collapsed') &&
          control.bottom + 8 + panel.height + 72 <= view.innerHeight)
      ) {
        top = Math.ceil(control.bottom) + 8;
      } else {
        inset = Math.ceil(view.innerHeight - control.top) + 8;
      }
    }
    overlay.style.setProperty('--aiob-video-control-top', top + 'px');
    overlay.style.setProperty('--aiob-video-control-inset', inset + 'px');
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
    view.removeEventListener('resize', schedule);
    view.removeEventListener('scroll', schedule, true);
    doc.removeEventListener('fullscreenchange', schedule);
    doc.removeEventListener('aiob-video-control-change', schedule);
  };
}
