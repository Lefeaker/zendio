const DEEPSEEK_MIN_SCROLL_STEP_PX = 480;
// Virtual lists refine their height as rows are measured. Confirm the actual
// bottom twice and fail closed if the page keeps extending or stops scrolling.
export async function scanWindows(
  container: HTMLElement,
  visit: (position: number) => Promise<void>,
  fail: () => never
) {
  let position = 0;
  let bottom = -1;
  for (let n = 0; n < 1024; n++) {
    await visit(position);
    const height = Math.max(container.clientHeight, 1);
    const end = Math.max(0, container.scrollHeight - height);
    const actual = container.scrollTop;
    if (actual >= end - 1) {
      if (bottom === end) return;
      bottom = end;
      position = end;
    } else {
      bottom = -1;
      const next = Math.min(
        end,
        actual + Math.max(Math.floor(height * 0.8), DEEPSEEK_MIN_SCROLL_STEP_PX)
      );
      if (next <= position) fail();
      position = next;
    }
  }
  fail();
}

export function coversViewport(
  container: HTMLElement,
  window: readonly { element: HTMLElement }[]
) {
  const rect = container.getBoundingClientRect();
  return window.some(({ element }) => {
    const row = element.getBoundingClientRect();
    return row.height > 0 && row.bottom > rect.top && row.top < rect.top + container.clientHeight;
  });
}
