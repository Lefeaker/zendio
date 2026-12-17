/* @vitest-environment jsdom */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { selection as mkSelection } from '../../utils/typeHelpers';
import { testPlatformHarness } from '../../setup/productSetup';
import type { TestPlatformHarness } from '../../utils/platformTestHarness';
import type {
  ClipPromptRequest,
  ClipPromptResponse
} from '@content/clipper/application/clipPromptGateway';
import type {
  ReaderSessionAdapter,
  SelectionClipDependencies
} from '@content/clipper/services/selectionController';
import * as selectionExtractor from '@content/extractors/selectionExtractor';
import type { SelectionClipResult } from '@content/extractors/selectionExtractor';
import {
  __resetContentSessionRegistryForTests,
  registerReaderSession,
  registerVideoSession
} from '@content/runtime/contentSessionRegistry';
import type { SelectionPromptLifecycleHandlers } from '@content/runtime/clipFlowTypes';
import type { VideoSessionStartOptions } from '@content/video/application/videoSessionPort';

const getContentI18nResourceMock = vi.hoisted(() => vi.fn(() => null));
const getContentMessagesMock = vi.hoisted(() =>
  vi.fn(async () => ({
    exportFragmentCommentHeading: 'Catalog Comment Heading'
  }))
);

vi.mock('@content/i18n/context', () => ({
  getContentI18nResource: getContentI18nResourceMock,
  getContentMessages: getContentMessagesMock
}));

const extractSelectionClip = selectionExtractor.extractSelectionClip;
const extractSelectionClipMock = vi.spyOn(selectionExtractor, 'extractSelectionClip');
const explicitDestinations: ReadonlyArray<NonNullable<ClipPromptResponse['destination']>> = [
  { kind: 'downloads' },
  { kind: 'vault', vaultId: 'research' }
];
let promptMock: ReturnType<
  typeof vi.fn<(...args: [ClipPromptRequest]) => Promise<ClipPromptResponse>>
>;
const platformHarness: TestPlatformHarness = testPlatformHarness;

describe('content selectionController service', () => {
  beforeEach(async () => {
    promptMock = vi.fn<(...args: [ClipPromptRequest]) => Promise<ClipPromptResponse>>();
    extractSelectionClipMock.mockReset();
    getContentI18nResourceMock.mockReset();
    getContentI18nResourceMock.mockReturnValue(null);
    getContentMessagesMock.mockReset();
    getContentMessagesMock.mockResolvedValue({
      exportFragmentCommentHeading: 'Catalog Comment Heading'
    });
    await platformHarness.storage.sync.clear();
    await platformHarness.storage.sync.set('options', {});
    __resetContentSessionRegistryForTests(document);
  });

  afterEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    __resetContentSessionRegistryForTests(document);
  });

  function createSelection(text: string, html = `<p>${text}</p>`): Selection {
    const template = document.createElement('template');
    template.innerHTML = html;
    const fragment = template.content;
    const range = document.createRange();
    const textNode = document.createTextNode(text);
    fragment.appendChild(textNode);
    range.setStart(textNode, 0);
    range.setEnd(textNode, text.length);

    const selection = mkSelection({
      rangeCount: 1,
      isCollapsed: false,
      anchorNode: fragment.firstChild,
      focusNode: fragment.firstChild,
      anchorOffset: 0,
      focusOffset: text.length,
      toString: () => text,
      getRangeAt: () => range,
      removeAllRanges: vi.fn()
    });

    return selection;
  }

  async function createController() {
    const module = await import('@content/clipper/services/selectionController');
    const readerSessionStart = vi.fn<ReaderSessionAdapter['start']>().mockResolvedValue(undefined);
    const readerSession: ReaderSessionAdapter = {
      ingestExternalHighlight: vi.fn<ReaderSessionAdapter['ingestExternalHighlight']>(),
      start: readerSessionStart
    };
    const readerSessionFactory = vi.fn<SelectionClipDependencies['createReaderSession']>(
      () => readerSession
    );
    const videoSessionStart = vi
      .fn<(options?: VideoSessionStartOptions) => Promise<void>>()
      .mockResolvedValue(undefined);
    const videoSessionIngest = vi.fn();
    const videoSessionFactory = vi.fn().mockReturnValue({
      start: videoSessionStart,
      ingestTextCapture: videoSessionIngest
    });
    const controller = module.createSelectionController({
      prompt: {
        requestSelectionAction: promptMock
      },
      optionsRepository: {
        get: vi.fn().mockResolvedValue({
          fragmentClipper: {
            useFootnoteFormat: false,
            captureContext: true,
            contextLength: 200,
            contextMode: 'chars',
            selectionTriggerMode: 'direct',
            selectionModifierKeys: []
          }
        }),
        onChange: vi.fn().mockReturnValue(() => {})
      } as never,
      createReaderSession: readerSessionFactory,
      createVideoSession: videoSessionFactory
    });
    return {
      controller,
      readerSessionFactory,
      readerSessionStart,
      videoSessionFactory,
      videoSessionStart,
      videoSessionIngest
    };
  }

  it('reopens a failed submission with its original text and destination without resending', async () => {
    const { controller } = await createController();
    const destination = { kind: 'vault' as const, vaultId: 'qa' };
    promptMock
      .mockResolvedValueOnce({ action: 'clip', comment: 'My note', destination })
      .mockResolvedValueOnce({ action: 'cancel', comment: '' });
    extractSelectionClipMock.mockImplementationOnce(extractSelectionClip);
    const retry = vi.fn<NonNullable<SelectionPromptLifecycleHandlers['onRetryAvailable']>>();
    const original = createSelection('Original');
    await controller.handleSelectionClip(document, document.location.href, original, {
      onRetryAvailable: retry
    });
    await retry.mock.calls[0]?.[0]();
    expect(promptMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        selectedText: 'Original',
        initialComment: 'My note',
        initialDestination: destination
      })
    );
    promptMock.mockResolvedValue({ action: 'cancel', comment: '' });
    await controller.handleSelectionClip(
      document,
      document.location.href,
      createSelection('Original')
    );
    expect(promptMock.mock.lastCall?.[0].initialComment).toBeUndefined();
    await controller.handleSelectionClip(document, document.location.href, original);
    expect(promptMock.mock.lastCall?.[0].initialComment).toBe('My note');
    expect(extractSelectionClipMock).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale failure after another selection has started', async () => {
    const { controller } = await createController();
    promptMock
      .mockResolvedValueOnce({ action: 'clip', comment: 'Old' })
      .mockResolvedValueOnce({ action: 'cancel', comment: '' });
    extractSelectionClipMock.mockImplementationOnce(extractSelectionClip);
    const retry = vi.fn<NonNullable<SelectionPromptLifecycleHandlers['onRetryAvailable']>>();
    await controller.handleSelectionClip(document, document.location.href, createSelection('One'), {
      onRetryAvailable: retry
    });
    await controller.handleSelectionClip(document, document.location.href, createSelection('Two'));
    expect(await retry.mock.calls[0]?.[0]()).toBeNull();
    expect(promptMock).toHaveBeenCalledTimes(2);
  });

  it('returns null when dialog is cancelled', async () => {
    promptMock.mockResolvedValue({ action: 'cancel', comment: '' });
    const selection = createSelection('Selected text');

    const { controller } = await createController();
    const result = await controller.handleSelectionClip(document, 'https://example.com', selection);

    expect(result).toBeNull();
    expect(extractSelectionClipMock).not.toHaveBeenCalled();
  });

  it.each(['prompt', 'video start'] as const)(
    'captures text, HTML and a live cloned range before %s can mutate selection',
    async (boundary) => {
      document.body.innerHTML = '<p id="source"><strong>Original</strong></p><p id="next">Next</p>';
      const source = document.getElementById('source');
      const next = document.getElementById('next');
      const selection = document.getSelection();
      if (!source || !next || !selection) throw new Error('Missing selection fixture');
      const range = document.createRange();
      range.selectNodeContents(source);
      selection.addRange(range);
      const cloneRange = vi.spyOn(range, 'cloneRange');
      const { controller, readerSessionStart, videoSessionStart, videoSessionIngest } =
        await createController();
      let release: (() => void) | undefined;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      promptMock.mockImplementation(async () => {
        await pending;
        return { action: 'reader', comment: 'note' };
      });
      videoSessionStart.mockReturnValueOnce(pending);

      const operation =
        boundary === 'prompt'
          ? controller.handleSelectionClip(document, 'https://example.com', selection)
          : controller.handleVideoSelectionClip(document, 'https://example.com', selection);
      expect(cloneRange).toHaveBeenCalledTimes(1);
      const savedRange: unknown = cloneRange.mock.results[0]?.value;
      if (!(savedRange instanceof Range)) throw new Error('Selection range was not captured');
      expect(savedRange).not.toBe(range);
      expect(savedRange.toString()).toBe('Original');
      if (boundary === 'prompt') {
        expect(promptMock).toHaveBeenCalledWith(
          expect.objectContaining({ selectedText: 'Original' })
        );
      } else {
        expect(videoSessionStart).toHaveBeenCalledTimes(1);
        expect(videoSessionIngest).not.toHaveBeenCalled();
      }

      source.innerHTML = 'Changed';
      selection.removeAllRanges();
      const nextRange = document.createRange();
      nextRange.selectNodeContents(next);
      selection.addRange(nextRange);
      if (!release) throw new Error('Missing pending operation release');
      release();
      await operation;

      if (boundary === 'prompt') {
        expect(readerSessionStart).toHaveBeenCalledWith({
          range: savedRange,
          selectedHtml: '<strong>Original</strong>',
          selectedText: 'Original',
          comment: 'note'
        });
      } else {
        expect(videoSessionIngest).toHaveBeenCalledWith(
          '<strong>Original</strong>',
          'Original',
          '',
          savedRange
        );
      }
      expect(savedRange.startContainer).toBe(source);
      expect(selection.rangeCount).toBe(0);
    }
  );

  it.each(['prompt', 'video start'] as const)(
    'propagates %s failure without consuming the selection',
    async (boundary) => {
      const selection = createSelection('Selected text');
      const removeRanges = vi.spyOn(selection, 'removeAllRanges');
      const { controller, videoSessionStart, videoSessionIngest } = await createController();
      const failure = new Error('selection operation rejected');
      promptMock.mockRejectedValue(failure);
      videoSessionStart.mockRejectedValue(failure);
      const operation =
        boundary === 'prompt'
          ? controller.handleSelectionClip(document, 'https://example.com', selection)
          : controller.handleVideoSelectionClip(document, 'https://example.com', selection);
      await expect(operation).rejects.toBe(failure);
      expect(removeRanges).not.toHaveBeenCalled();
      expect(extractSelectionClipMock).not.toHaveBeenCalled();
      expect(videoSessionIngest).not.toHaveBeenCalled();
    }
  );

  it('extracts selection clip with merged configuration when confirmed', async () => {
    promptMock.mockResolvedValue({ action: 'clip', comment: 'note' });
    const selection = createSelection('Selected text');

    const clipResult: SelectionClipResult = {
      type: 'clipper',
      title: 'note',
      pageTitle: 'note',
      markdown: '# note',
      meta: {
        operationId: 'op_fixture1',
        exportStartedAt: 0,
        url: 'https://example.com/',
        fragmentUrl: 'https://example.com/#:~:text=Selected%20text',
        domain: 'example.com',
        clippedAtISO: '1970-01-01T00:00:00.000Z',
        hasComment: true,
        selectedTextPreview: 'Selected text',
        sourceUrl: 'https://example.com',
        resolvedUrl: 'https://example.com/'
      }
    };
    extractSelectionClipMock.mockResolvedValue(clipResult);

    await testPlatformHarness.storage.sync.set('options', {
      fragmentClipper: {
        useFootnoteFormat: false,
        captureContext: true,
        contextLength: 50,
        contextMode: 'sentences'
      }
    });

    const { controller } = await createController();
    const result = await controller.handleSelectionClip(document, 'https://example.com', selection);

    expect(result).toEqual(clipResult);
    expect(extractSelectionClipMock).toHaveBeenCalledTimes(1);
    const args = extractSelectionClipMock.mock.calls[0][0];
    expect(args.userComment).toBe('note');
    expect(args.config).toEqual({
      useFootnoteFormat: false,
      captureContext: true,
      contextLength: 200,
      contextMode: 'chars',
      selectionTriggerMode: 'direct',
      selectionModifierKeys: ['shift'],
      keyboardShortcutsEnabled: true
    });
    expect(args.commentHeading).toBe('Catalog Comment Heading');
  });

  it('preserves real fragment markdown, comment and destination through the controller', async () => {
    document.body.innerHTML =
      '<article><p id="target">Selected <strong>content</strong></p></article>';
    const target = document.getElementById('target');
    const selection = document.getSelection();
    if (!target || !selection) throw new Error('Missing selection fixture');
    const range = document.createRange();
    range.selectNodeContents(target);
    selection.addRange(range);
    extractSelectionClipMock.mockImplementation(extractSelectionClip);
    promptMock.mockResolvedValue({
      action: 'clip',
      comment: 'Remember this',
      destination: { kind: 'downloads' }
    });
    const { controller } = await createController();
    const result = await controller.handleSelectionClip(
      document,
      'https://example.com/article',
      selection
    );
    expect(result?.markdown).toContain('Selected **content**');
    expect(result?.markdown).toContain('## 💭 Catalog Comment Heading');
    expect(result?.markdown).toContain('Remember this');
    expect(result?.meta).toMatchObject({
      selectedTextPreview: 'Selected content',
      hasComment: true,
      exportDestination: { kind: 'downloads' },
      sourceUrl: 'https://example.com/article'
    });
    expect(extractSelectionClipMock).toHaveBeenCalledTimes(1);
  });

  it('dispatches the exact reader highlight payload with an empty comment', async () => {
    document.body.innerHTML = '<div id="aiob-reader-panel"></div>';
    const selection = createSelection('Selected text');
    const range = selection.getRangeAt(0);
    const cloneRange = vi.spyOn(range, 'cloneRange');
    const removeRanges = vi.spyOn(selection, 'removeAllRanges');
    const highlights: unknown[] = [];
    const onHighlight = (event: Event) => {
      if (event instanceof CustomEvent) highlights.push(event.detail);
    };
    document.addEventListener('aiob-reader:add-highlight', onHighlight);
    try {
      promptMock.mockResolvedValue({ action: 'reader', comment: '  ' });
      const { controller, readerSessionFactory } = await createController();
      await controller.handleSelectionClip(document, 'https://example.com', selection);
      const savedRange: unknown = cloneRange.mock.results[0]?.value;
      if (!(savedRange instanceof Range)) throw new Error('Selection range was not captured');
      expect(highlights).toEqual([
        {
          range: savedRange,
          selectedHtml: 'Selected text',
          selectedText: 'Selected text',
          comment: ''
        }
      ]);
      expect(readerSessionFactory).not.toHaveBeenCalled();
      expect(removeRanges).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('aiob-reader:add-highlight', onHighlight);
    }
  });

  it.each([false, true, undefined])(
    'passes the effective export destination into confirmed selection clips with provenance %s',
    async (destinationSelectionIsExplicit) => {
      promptMock.mockResolvedValue({
        action: 'clip',
        comment: '',
        destination: { kind: 'downloads' },
        ...(destinationSelectionIsExplicit === undefined ? {} : { destinationSelectionIsExplicit })
      });
      const selection = createSelection('Selected text');
      const clipResult: SelectionClipResult = {
        type: 'clipper',
        title: 'note',
        pageTitle: 'note',
        markdown: '# note',
        meta: {
          operationId: 'op_fixture2',
          exportStartedAt: 0,
          url: 'https://example.com/',
          fragmentUrl: 'https://example.com/#:~:text=Selected%20text',
          domain: 'example.com',
          clippedAtISO: '1970-01-01T00:00:00.000Z',
          hasComment: false,
          selectedTextPreview: 'Selected text',
          sourceUrl: 'https://example.com',
          resolvedUrl: 'https://example.com/'
        }
      };
      extractSelectionClipMock.mockResolvedValue(clipResult);

      const { controller } = await createController();
      const result = await controller.handleSelectionClip(
        document,
        'https://example.com',
        selection
      );

      expect(result?.meta).toMatchObject({
        exportDestination: { kind: 'downloads' }
      });
    }
  );

  it('throws when selection is empty', async () => {
    promptMock.mockResolvedValue({ action: 'clip', comment: '' });
    const selection = createSelection('   ');

    const { controller } = await createController();
    await expect(
      controller.handleSelectionClip(document, 'https://example.com', selection)
    ).rejects.toThrow('Selected text is empty');
  });

  it('throws when there are no selection ranges', async () => {
    promptMock.mockResolvedValue({ action: 'clip', comment: '' });
    const selection = mkSelection({
      rangeCount: 0,
      isCollapsed: true,
      toString: () => '',
      removeAllRanges: vi.fn(),
      getRangeAt: () => {
        throw new Error('no range');
      }
    });

    const { controller } = await createController();
    await expect(
      controller.handleSelectionClip(document, 'https://example.com', selection)
    ).rejects.toThrow('No text selected');
  });

  it('fails when the localized fragment comment heading is unavailable', async () => {
    promptMock.mockResolvedValue({ action: 'clip', comment: 'note' });
    getContentMessagesMock.mockResolvedValueOnce({
      exportFragmentCommentHeading: '   '
    });
    const selection = createSelection('Selected text');

    const { controller } = await createController();
    await expect(
      controller.handleSelectionClip(document, 'https://example.com', selection)
    ).rejects.toThrow('Missing fragment comment heading');
    expect(extractSelectionClipMock).not.toHaveBeenCalled();
  });

  it('reuses registered reader session without falling back to window globals', async () => {
    promptMock.mockResolvedValue({ action: 'reader', comment: 'note' });
    const selection = createSelection('Selected text');
    const existingSession = {
      ingestExternalHighlight: vi.fn(),
      start: vi.fn()
    };
    registerReaderSession(existingSession, document);

    const { controller, readerSessionFactory } = await createController();
    const result = await controller.handleSelectionClip(document, 'https://example.com', selection);

    expect(result).toBeNull();
    expect(existingSession.ingestExternalHighlight).toHaveBeenCalledTimes(1);
    expect(readerSessionFactory).not.toHaveBeenCalled();
  });

  it('does not pin an implicit default destination into a new reader session', async () => {
    promptMock.mockResolvedValue({
      action: 'reader',
      comment: 'note',
      destination: { kind: 'downloads' },
      destinationSelectionIsExplicit: false
    });
    const selection = createSelection('Selected text');

    const { controller, readerSessionStart } = await createController();
    await controller.handleSelectionClip(document, 'https://example.com', selection);

    expect(readerSessionStart).toHaveBeenCalledWith(
      expect.not.objectContaining({
        destination: expect.anything()
      })
    );
  });

  it.each(explicitDestinations)(
    'pins an explicitly selected $kind destination into a new reader session',
    async (destination) => {
      promptMock.mockResolvedValue({
        action: 'reader',
        comment: 'note',
        destination,
        destinationSelectionIsExplicit: true
      });
      const selection = createSelection('Selected text');

      const { controller, readerSessionStart } = await createController();
      await controller.handleSelectionClip(document, 'https://example.com', selection);

      expect(readerSessionStart).toHaveBeenCalledWith(
        expect.objectContaining({
          comment: 'note',
          destination
        })
      );
    }
  );

  it('preserves legacy destination-bearing reader prompts without provenance', async () => {
    promptMock.mockResolvedValue({
      action: 'reader',
      comment: 'note',
      destination: { kind: 'vault', vaultId: 'legacy' }
    });
    const selection = createSelection('Selected text');

    const { controller, readerSessionStart } = await createController();
    await controller.handleSelectionClip(document, 'https://example.com', selection);

    expect(readerSessionStart).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: { kind: 'vault', vaultId: 'legacy' }
      })
    );
  });

  it('keeps an implicit Video destination live without pinning effective metadata', async () => {
    promptMock.mockResolvedValue({
      action: 'video',
      comment: 'note',
      destination: { kind: 'downloads' },
      destinationSelectionIsExplicit: false
    });

    const { controller, videoSessionStart } = await createController();
    await controller.handleSelectionClip(
      document,
      'https://www.youtube.com/watch?v=video',
      createSelection('Selected text')
    );

    expect(videoSessionStart).toHaveBeenCalledWith({
      destinationBootstrap: { provenance: 'implicit-default' }
    });
  });

  it.each(explicitDestinations)(
    'pins an explicitly selected $kind destination into a new Video session',
    async (destination) => {
      promptMock.mockResolvedValue({
        action: 'video',
        comment: 'note',
        destination,
        destinationSelectionIsExplicit: true
      });

      const { controller, videoSessionStart } = await createController();
      await controller.handleSelectionClip(
        document,
        'https://www.youtube.com/watch?v=video',
        createSelection('Selected text')
      );

      expect(videoSessionStart).toHaveBeenCalledWith({
        destinationBootstrap: { provenance: 'explicit', destination }
      });
    }
  );

  it('preserves legacy destination-bearing Video prompts as explicit', async () => {
    promptMock.mockResolvedValue({
      action: 'video',
      comment: 'note',
      destination: { kind: 'vault', vaultId: 'legacy' }
    });

    const { controller, videoSessionStart } = await createController();
    await controller.handleSelectionClip(
      document,
      'https://www.youtube.com/watch?v=video',
      createSelection('Selected text')
    );

    expect(videoSessionStart).toHaveBeenCalledWith({
      destinationBootstrap: {
        provenance: 'explicit',
        destination: { kind: 'vault', vaultId: 'legacy' }
      }
    });
  });

  it('rejects explicit Video provenance without a destination before ingestion', async () => {
    promptMock.mockResolvedValue({
      action: 'video',
      comment: 'note',
      destinationSelectionIsExplicit: true
    });

    const { controller, videoSessionFactory, videoSessionIngest } = await createController();

    await expect(
      controller.handleSelectionClip(
        document,
        'https://www.youtube.com/watch?v=video',
        createSelection('Selected text')
      )
    ).rejects.toThrow('VIDEO_DESTINATION_BOOTSTRAP_INVALID');
    expect(videoSessionFactory).not.toHaveBeenCalled();
    expect(videoSessionIngest).not.toHaveBeenCalled();
  });

  it('awaits Video bootstrap completion before ingesting the selection', async () => {
    promptMock.mockResolvedValue({
      action: 'video',
      comment: 'note',
      destination: { kind: 'downloads' },
      destinationSelectionIsExplicit: true
    });
    let resolveStart!: () => void;
    const startPending = new Promise<void>((resolve) => {
      resolveStart = resolve;
    });
    const { controller, videoSessionStart, videoSessionIngest } = await createController();
    videoSessionStart.mockReturnValueOnce(startPending);

    const result = controller.handleSelectionClip(
      document,
      'https://www.youtube.com/watch?v=video',
      createSelection('Selected text')
    );
    await Promise.resolve();

    expect(videoSessionIngest).not.toHaveBeenCalled();
    resolveStart();
    await result;
    expect(videoSessionIngest).toHaveBeenCalledTimes(1);
    expect(videoSessionStart.mock.invocationCallOrder[0]).toBeLessThan(
      videoSessionIngest.mock.invocationCallOrder[0] ?? 0
    );
  });

  it('reuses registered video session for selection clip', async () => {
    const selection = createSelection('Selected text');
    const existingSession = {
      start: vi.fn(),
      ingestTextCapture: vi.fn()
    };
    registerVideoSession(existingSession, document);

    const { controller, videoSessionFactory } = await createController();
    await controller.handleVideoSelectionClip(document, 'https://example.com/watch?v=1', selection);

    expect(existingSession.ingestTextCapture).toHaveBeenCalledTimes(1);
    expect(videoSessionFactory).not.toHaveBeenCalled();
  });
});
