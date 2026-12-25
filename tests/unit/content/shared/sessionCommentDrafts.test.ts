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

// A queued value can coincide with both an earlier commit and a later input.
// Enumerate every prefix, including a submitted empty comment, with no focused
// DOM node to accidentally preserve the text for us.
describe('comment input across queued submissions', () => {
  function controlledEditor() {
    const item = { id: 'row', comment: 'A' };
    const gates: Array<() => void> = [];
    const submitDraft = vi.fn(() => new Promise<void>((resolve) => gates.push(resolve)));
    const { controller } = createController({ items: [item], submitDraft });
    const field = document.createElement('textarea');
    function input(value: string) {
      field.value = value;
      controller.handleInput(field, item.id);
    }
    return { item, gates, controller, input };
  }

  it.each([1, 2, 3, 4])(
    'keeps the latest value after any %i queued Enter presses',
    async (depth) => {
      const values = ['A', 'B', ''];
      let sequences: string[][] = [[]];
      for (let i = 0; i < depth; i++)
        sequences = sequences.flatMap((prefix) => values.map((value) => [...prefix, value]));
      for (const sequence of sequences)
        for (const latest of [...values, 'C']) {
          const { item, controller, input, gates } = controlledEditor();
          const saves = sequence.map((value) => {
            input(value);
            return controller.submit(item.id, value);
          });
          input(latest);
          for (const [i, comment] of sequence.entries()) {
            item.comment = comment;
            controller.reconcile([item]);
            gates[i]();
            await saves[i];
            const view = controller.withDraft(item);
            const message = JSON.stringify({ sequence, latest, i });
            expect(view.draft ?? view.comment, message).toBe(latest);
            expect(controller.snapshot(), message).toEqual(
              comment === latest ? {} : { row: latest }
            );
          }
          item.comment = 'external update';
          controller.reconcile([item]);
          if (latest === sequence.at(-1)) expect(controller.snapshot()).toEqual({});
        }
    }
  );

  it('accepts normalized text but preserves a later input with the original whitespace', async () => {
    for (const typedAgain of [false, true]) {
      const { item, controller, input, gates } = controlledEditor();
      const raw = '  B  ';
      input(raw);
      const save = controller.submit(item.id, raw);
      if (typedAgain) {
        input('C');
        input(raw);
      }
      item.comment = 'B';
      controller.reconcile([item]);
      controller.restore(item.id, undefined);
      gates[0]();
      await save;
      expect(controller.snapshot()).toEqual(typedAgain ? { row: raw } : {});
    }
  });

  it('rebases empty input on rollback even when the failed text had absorbed it', async () => {
    const { item, controller, input, gates } = controlledEditor();
    input('B');
    const save = controller.submit(item.id, 'B');
    item.comment = 'B';
    controller.reconcile([item]);
    input('');
    item.comment = '';
    controller.reconcile([item]);
    expect(controller.snapshot()).toEqual({});
    item.comment = 'A';
    controller.reconcile([item]);
    controller.restore(item.id, 'B');
    gates[0]();
    await save;
    expect(controller.snapshot()).toEqual({ row: '' });
  });

  it('captures Enter before further input in the same event turn', async () => {
    const { controller, submitDraft } = createController();
    const field = document.createElement('textarea');
    field.value = 'submitted';
    controller.handleKeydown(new KeyboardEvent('keydown', { key: 'Enter' }), field, 'capture-1');
    field.value = 'later';
    controller.handleInput(field, 'capture-1');
    await Promise.resolve();
    expect(submitDraft).toHaveBeenCalledWith('capture-1', 'submitted');
    expect(controller.snapshot()).toEqual({ 'capture-1': 'later' });
  });

  it.each(['cancel', 'delete'])(
    'retires pending input on %s, including when an id is reused',
    async (action) => {
      const { item, controller, input, gates } = controlledEditor();
      input('B');
      const save = controller.submit(item.id, 'B');
      input('A');
      if (action === 'delete') controller.reconcile([]);
      else controller.clear(item.id);
      item.comment = 'replacement';
      controller.reconcile([item]);
      expect(controller.snapshot()).toEqual({});
      input('B');
      gates[0]();
      await save;
      expect(controller.snapshot()).toEqual({ row: 'B' });
    }
  );
});
