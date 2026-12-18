/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindVideoPanelPlacement } from '@content/video/ui/videoPanelPlacement';

describe('video panel placement on a scrolled page', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it.each([
    ['absolute', 319.5, '165px'],
    ['fixed', 559.5, '89px'],
    ['sticky', 559.5, '89px']
  ] as const)(
    'reserves the original clearance when mounting over a %s player',
    (position, top, expected) => {
      vi.stubGlobal('scrollY', 164);
      vi.stubGlobal('innerHeight', 640);
      const player = document.body.appendChild(document.createElement('div'));
      player.style.position = position;
      const button = player.appendChild(document.createElement('button'));
      button.dataset.aiobVideoControlBarButton = 'true';
      const overlay = document.body.appendChild(document.createElement('div'));
      const modal = overlay.appendChild(document.createElement('div'));
      modal.className = 'resource-modal';
      vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(633, top, 31, 31));
      vi.spyOn(modal, 'getBoundingClientRect').mockReturnValue(new DOMRect(460, 274, 448, 314));
      const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
      const dispose = bindVideoPanelPlacement(overlay);
      try {
        frame.mock.calls[0]?.[0](0);
        expect(overlay.style.getPropertyValue('--aiob-video-control-inset')).toBe(expected);
        expect(overlay.style.getPropertyValue('--aiob-video-control-top')).toBe('0px');
      } finally {
        dispose();
      }
    }
  );
});
