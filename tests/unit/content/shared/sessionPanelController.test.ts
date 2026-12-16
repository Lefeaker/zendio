/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReaderDialogPanel } from '@content/reader/ui/ReaderDialogPanel';
import { VideoDialogPanel } from '@content/video/ui/VideoDialogPanel';
import { DEFAULT_SESSION_MESSAGES as reader } from '@content/reader/sessionMessages';
import { DEFAULT_SESSION_MESSAGES as video } from '@content/video/sessionMessages';
import { panelStyleSheetManager } from '@content/shared/panels/styleSheetManager';
import * as editor from '@content/shared/panels/notebookEditor';
import type { StyleAttachmentResult } from '@ui/foundation/style-host';

vi.mock('@content/runtime/popupCoordinatorAccess', () => ({
  resolveContentPopupCoordinator: () => null
}));

function mount(mode: 'reader' | 'video', ready: Promise<StyleAttachmentResult>) {
  const attachment = { ready, refresh: () => ready, dispose: vi.fn() };
  const method = mode === 'reader' ? 'applyReaderStyles' : 'applyVideoStyles';
  vi.spyOn(panelStyleSheetManager, method).mockReturnValue(attachment);
  const callbacks = {
    notebook: {
      read: () => ({ notebook: 'note', notebookBase: 'original' }),
      source: () => Promise.resolve('original'),
      write: vi.fn()
    },
    onFinish: vi.fn(),
    onCancel: vi.fn(),
    onDeleteHighlight: vi.fn(),
    onFocusHighlight: vi.fn(),
    onSubmitHighlightEdit: vi.fn(),
    onAddCapture: vi.fn(),
    onDeleteCapture: vi.fn(),
    onFocusCapture: vi.fn(),
    onToggleScreenshot: vi.fn(),
    onSubmitCaptureEdit: vi.fn()
  };
  const panel =
    mode === 'reader'
      ? new ReaderDialogPanel({ texts: reader.panel, callbacks })
      : new VideoDialogPanel({ texts: video.panel, callbacks });
  panel.show();
  const root = panel.element.shadowRoot;
  if (!root) throw new Error('Missing session shadow root');
  return { panel, root, attachment, callbacks };
}

describe.each<'reader' | 'video'>(['reader', 'video'])('%s shared session lifecycle', (mode) => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('keeps the editor mounted during updates and awaits its pending work before export', async () => {
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const binding = {
      dismiss: vi.fn(),
      end: vi.fn(),
      refresh: vi.fn(),
      flush: vi.fn(() => pending),
      dispose: vi.fn()
    };
    const create = vi.spyOn(editor, 'createNotebookEditor').mockReturnValue(binding);
    const { panel, root, callbacks } = mount(mode, Promise.resolve({ status: 'ready' }));
    try {
      const toggle = root.querySelector<HTMLButtonElement>('.session-notebook-toggle');
      const sheet = root.querySelector('.session-notebook-editor');
      expect(sheet).toBeTruthy();
      toggle?.click();
      await vi.waitFor(() => expect(binding.refresh).toHaveBeenCalledWith('note', 'original'));
      binding.refresh.mockClear();
      panel.updateHint('New status');
      await vi.waitFor(() => expect(binding.refresh).toHaveBeenCalledWith('note', 'original'));
      expect(create).toHaveBeenCalledTimes(1);
      expect(root.querySelector('.session-notebook-editor')).toBe(sheet);
      expect(root.querySelector('.session-notebook-toggle')).toBe(toggle);
      root.querySelector<HTMLButtonElement>(`[data-action-id="${mode}:finish"]`)?.click();
      await vi.waitFor(() => expect(binding.flush).toHaveBeenCalledTimes(1));
      expect(callbacks.onFinish).not.toHaveBeenCalled();
      complete();
      await vi.waitFor(() => expect(callbacks.onFinish).toHaveBeenCalledTimes(1));
    } finally {
      complete();
      panel.destroy();
    }
    expect(binding.dispose).toHaveBeenCalledTimes(1);
  });

  it('tears down the notebook on failed style loading and never remounts a disposed panel', async () => {
    const { panel, root, attachment } = mount(
      mode,
      Promise.resolve({ status: 'failed', code: 'STYLE_ASSET_LOAD_FAILED' })
    );
    expect(root.querySelector('.session-notebook-toggle')).toBeTruthy();
    await vi.waitFor(() => expect(panel.element.isConnected).toBe(false));
    expect(root.querySelector('.session-notebook-toggle')).toBeNull();
    expect(root.querySelector('.session-notebook-editor')).toBeNull();
    panel.updateCount(2);
    panel.show();
    expect(panel.element.isConnected).toBe(false);
    panel.destroy();
    expect(attachment.dispose).toHaveBeenCalledTimes(1);
  });
});
