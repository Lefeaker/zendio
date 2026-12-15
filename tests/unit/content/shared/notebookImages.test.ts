import { it, expect, vi } from 'vitest';
import { collectNotebookImages } from '@content/shared/panels/notebookImages';
const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@shared/di', () => ({
  TOKENS: { platformServices: 'platformServices' },
  getService: () => ({ messaging: { send } })
}));
it.each([
  [51, 0],
  [3, 48]
])(
  'rejects %i clipboard images with %i reserved before fetching bytes',
  async (count, reserved) => {
    const body = Array.from(
      { length: count },
      (_, i) => '![a](aiob-attachment:ai-image-' + String(i).padStart(64, '0') + ')'
    ).join('\n');
    await expect(collectNotebookImages(body, 'reader', reserved)).rejects.toMatchObject({
      result: { code: 'CLIP_EXPORT_CAPACITY_EXCEEDED' }
    });
    expect(send).not.toHaveBeenCalled();
  }
);
