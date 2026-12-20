/* @vitest-environment jsdom */

import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { SessionCommentDraftController } from '@content/shared/panels/sessionCommentDrafts';

type SubmitDraftMock = Mock<(id: string, draft: string) => void | Promise<void>>;
type DraftChangeMock = Mock<(drafts: Record<string, string>) => void>;

function createController(
  overrides: {
    getRoot?: () => ParentNode | null;
    items?: Array<{ id: string; comment: string }>;
    onChange?: DraftChangeMock;
    submitDraft?: SubmitDraftMock;
  } = {}
) {
  const items = overrides.items ?? [{ id: 'capture-1', comment: 'Saved comment' }];
  const submitDraft =
    overrides.submitDraft ??
    vi.fn<(id: string, draft: string) => Promise<void>>(() => Promise.resolve());
  const onChange = overrides.onChange ?? vi.fn<(drafts: Record<string, string>) => void>();
  const controller = new SessionCommentDraftController({
    datasetKey: 'captureInput',
    inputSelector: '[data-capture-input]',
    getItems: () => items,
    getRoot: overrides.getRoot ?? (() => null),
    submitDraft,
    onChange
  });

  return { controller, items, onChange, submitDraft };
}

describe('SessionCommentDraftController', () => {
  it('snapshot captures rendered inputs before returning drafts', () => {
    const root = document.createElement('div');
    const input = document.createElement('textarea');
    input.dataset.captureInput = 'capture-1';
    input.value = 'Unsaved draft';
    root.append(input);
    const { controller } = createController({ getRoot: () => root });

    expect(controller.snapshot()).toEqual({
      'capture-1': 'Unsaved draft'
    });
  });

  it('uses the first match per capture, preserving hidden edits and legacy input line breaks', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <textarea data-capture-input="a">first</textarea>
      <input data-capture-input="b" value="twolines">
      <div class="session-item-list" hidden><textarea data-capture-input="c">stale</textarea></div>
    `;
    const first = { id: 'a', comment: 'first' };
    const { controller, onChange } = createController({
      getRoot: () => root,
      items: [
        first,
        { id: 'a', comment: 'last' },
        { id: 'b', comment: '' },
        { id: 'c', comment: '' }
      ]
    });
    const edits = { b: 'two\r\nlines', c: 'new' };
    controller.hydrate(edits);
    expect(controller.snapshot()).toEqual(edits);
    first.comment = 'changed';
    expect(controller.snapshot()).toEqual({ ...edits, a: 'first' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reads the rendered list once and looks up comments in linear work before finish', async () => {
    let reads = 0;
    const root = document.createElement('div');
    const items = Array.from({ length: 20 }, (_, index) => {
      const input = document.createElement('textarea');
      const id = String(index);
      input.dataset.captureInput = id;
      input.value = index ? 'saved' : 'pending';
      root.append(input);
      return {
        get id() {
          reads++;
          return id;
        },
        comment: 'saved'
      };
    });
    const { controller, submitDraft } = createController({ getRoot: () => root, items });
    const scans = vi.spyOn(root, 'querySelectorAll');
    await controller.runAfterFlush(() => {});
    expect(submitDraft).toHaveBeenCalledTimes(1);
    expect(submitDraft).toHaveBeenCalledWith('0', 'pending');
    expect(reads).toBeLessThanOrEqual(2 * items.length);
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it('notifies with the current snapshot only when the draft value changes', () => {
    const { controller, onChange } = createController();

    controller.remember('capture-1', 'Draft note');
    controller.remember('capture-1', 'Draft note');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({
      'capture-1': 'Draft note'
    });
  });

  it('notifies when clear or flush removes drafts', async () => {
    const { controller, onChange, submitDraft } = createController();

    controller.remember('capture-1', 'Draft note');
    onChange.mockClear();
    controller.clear('capture-1');
    expect(onChange).toHaveBeenCalledWith({});

    controller.remember('capture-1', 'Another draft');
    onChange.mockClear();
    await controller.runAfterFlush(vi.fn(() => Promise.resolve(undefined)));

    expect(submitDraft).toHaveBeenCalledWith('capture-1', 'Another draft');
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it('flushes the starting draft snapshot even when submit side effects mutate the live store', async () => {
    const items = [
      { id: 'capture-1', comment: '' },
      { id: 'capture-6', comment: '' }
    ];
    const controllerRef: {
      current?: SessionCommentDraftController<(typeof items)[number]>;
    } = {};
    const submitDraft = vi.fn((id: string) => {
      if (id === 'capture-1') {
        controllerRef.current?.clear('capture-6');
      }
      return Promise.resolve(undefined);
    });
    const controller = new SessionCommentDraftController({
      datasetKey: 'captureInput',
      inputSelector: '[data-capture-input]',
      getItems: () => items,
      getRoot: () => null,
      submitDraft
    });
    controllerRef.current = controller;

    controller.remember('capture-1', 'first draft');
    controller.remember('capture-6', 'sixth draft');
    await controller.runAfterFlush(vi.fn(() => Promise.resolve(undefined)));

    expect(submitDraft).toHaveBeenCalledWith('capture-1', 'first draft');
    expect(submitDraft).toHaveBeenCalledWith('capture-6', 'sixth draft');
  });

  it('does not clear a newer draft value written during async submit', async () => {
    const items = [{ id: 'capture-6', comment: '' }];
    const controllerRef: {
      current?: SessionCommentDraftController<(typeof items)[number]>;
    } = {};
    const submitDraft = vi.fn(() => {
      controllerRef.current?.remember('capture-6', 'newer live draft');
      return Promise.resolve(undefined);
    });
    const controller = new SessionCommentDraftController({
      datasetKey: 'captureInput',
      inputSelector: '[data-capture-input]',
      getItems: () => items,
      getRoot: () => null,
      submitDraft
    });
    controllerRef.current = controller;

    controller.remember('capture-6', 'submitted draft');
    await controller.runAfterFlush(vi.fn(() => Promise.resolve(undefined)));

    expect(submitDraft).toHaveBeenCalledWith('capture-6', 'submitted draft');
    expect(controller.snapshot()).toEqual({ 'capture-6': 'newer live draft' });
  });

  it('hydrate restores drafts without submitting or scheduling persistence', () => {
    const { controller, items, onChange, submitDraft } = createController();

    controller.hydrate({
      'capture-1': 'Restored draft'
    });

    expect(controller.withDraft(items[0]!)).toEqual({
      ...items[0]!,
      draft: 'Restored draft'
    });
    expect(submitDraft).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('supports delegated input and Enter handling without binding per-item listeners', async () => {
    const { controller, submitDraft } = createController();
    const input = document.createElement('input');
    input.value = 'delegated draft';

    controller.handleInput(input, 'capture-1');
    const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    controller.handleKeydown(event, input, 'capture-1');
    await Promise.resolve();

    expect(event.defaultPrevented).toBe(true);
    expect(submitDraft).toHaveBeenCalledWith('capture-1', 'delegated draft');
  });
});
