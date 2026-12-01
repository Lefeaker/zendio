import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_OPTIONS } from '../../../src/shared/config';
import type { ClipPayload } from '../../../src/shared/types';
import type { Options } from '../../../src/background/store';
import { classifyForClipSave } from '../../../src/background/application/clipClassificationMetadata';
import { registerService, resetGlobalRegistry, TOKENS } from '../../../src/shared/di';
import { createPreviewPlatformServices } from '../../../src/platform/preview/services';
import { createFetchRestClient } from '../../../src/infrastructure/restClient';
import {
  processClipPayload,
  clipProcessingFailureResult
} from '../../../src/background/application/clipProcessor';
import { errorHandler } from '../../../src/shared/errors';
import {
  awaitClipSaveResult,
  type ClipAttachmentProgress
} from '../../../src/shared/types/clipResult';

let options: Options;
vi.mock('../../../src/background/store', () => ({ getOptions: () => Promise.resolve(options) }));
vi.mock('../../../src/background/services/analyticsEvents', () => ({
  trackUsageEvent: () => Promise.resolve(),
  trackActivationMilestoneIfNeeded: () => Promise.resolve()
}));
vi.mock('../../../src/background/services/usageStats', () => ({
  recordClipUsage: () => Promise.resolve()
}));

function payload(): ClipPayload {
  return {
    type: 'video',
    title: 'Deadline note',
    markdown: '![one](attachment://one)\n![two](attachment://two)\n![three](attachment://three)',
    meta: {
      operationId: 'op_deadline123',
      url: 'https://example.test/video',
      attachments: ['one', 'two', 'three'].map((id) => ({
        id,
        fileName: `${id}.png`,
        mimeType: 'image/png',
        content: { encoding: 'base64', data: 'YQ==', byteLength: 1 }
      }))
    }
  };
}

function useTransport(request: typeof fetch) {
  const platform = createPreviewPlatformServices();
  platform.restClient = createFetchRestClient(request);
  registerService(TOKENS.platformServices, () => platform);
}

beforeEach(() => {
  vi.useFakeTimers();
  options = {
    ...DEFAULT_OPTIONS,
    classifier: { ...DEFAULT_OPTIONS.classifier, enabled: false },
    templates: { ...DEFAULT_OPTIONS.templates, video: 'Videos/{title}' },
    rest: {
      baseUrl: 'https://example.test',
      httpsUrl: 'https://example.test',
      httpUrl: 'http://alternate.test',
      vault: 'Vault',
      apiKey: 'test'
    },
    vaultRouter: { vaults: [], rules: [], defaultVaultId: '' }
  };
  vi.spyOn(errorHandler, 'handle').mockImplementation(() => new Promise(() => undefined));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetGlobalRegistry();
});

it('shares one deadline across attachments, preserves confirmations and never writes the remaining attachment or note', async () => {
  let resolveSecond = (_response: Response) => {};
  const request = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(new Response(null, { status: 200 })), 80_000)
        )
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecond = resolve;
        })
    );
  useTransport(request);
  const result = processClipPayload(payload()).catch(clipProcessingFailureResult);
  const reply = awaitClipSaveResult(() => result);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(80_000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(40_000);
  const failure = await result;
  expect(failure).toMatchObject({
    success: false,
    outcome: 'unknown',
    failureCategory: 'timeout',
    stage: 'attachments',
    attachmentProgress: {
      phase: 'attachments',
      total: 3,
      confirmed: [{ id: 'one' }]
    }
  });
  await expect(reply).resolves.toMatchObject({
    outcome: 'unknown',
    attachmentProgress: { confirmed: [{ id: 'one' }] }
  });
  expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  resolveSecond(new Response(null, { status: 200 }));
  await vi.advanceTimersByTimeAsync(40_000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(failure).toMatchObject({ attachmentProgress: { confirmed: [{ id: 'one' }] } });
});

it('includes classification time in the save deadline and sends no PUT after it expires', async () => {
  options.classifier = { ...DEFAULT_OPTIONS.classifier, enabled: true, timeoutMs: 300_000 };
  const request = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => undefined));
  vi.stubGlobal('fetch', request);
  useTransport(request);
  try {
    const original = payload();
    const result = processClipPayload({
      ...original,
      markdown: `---\ntags: []\n---\n\n${original.markdown}`
    }).catch(clipProcessingFailureResult);
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(result).resolves.toMatchObject({
      outcome: 'failed',
      failureCategory: 'timeout',
      stage: 'prepare'
    });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([false, true])(
  'writes classification and respects reserved fields (custom=%s)',
  async (custom) => {
    options.classifier = { ...DEFAULT_OPTIONS.classifier, provider: 'openai', enabled: true };
    if (custom) {
      options.yamlConfig = {
        globalFields: [{ name: 'classification_topics', enabled: false, type: 'array' }]
      };
    }
    const classifier = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    type: 'documentation',
                    tags: ['existing', '#science'],
                    topics: ['Physics']
                  })
                }
              }
            ]
          })
        )
      )
    );
    const sink = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', classifier);
    useTransport(sink);
    try {
      await processClipPayload({
        ...payload(),
        markdown: '---\ntype: "video"\ntags: ["existing"]\n---\n\nBody',
        meta: { platform: 'youtube' }
      });
      expect(classifier).toHaveBeenCalledOnce();
      expect(sink.mock.calls[0]?.[1]?.body).toBe(
        '---\ntype: "video"\ntags: ["existing","science"]\n' +
          (custom ? '' : 'classification_topics: ["Physics"]\n') +
          'classification_type: "documentation"\n---\n\nBody'
      );
    } finally {
      vi.unstubAllGlobals();
    }
  }
);

it('skips classification when Downloads discards the only platform placeholder', async () => {
  options.classifier = { ...DEFAULT_OPTIONS.classifier, provider: 'openai', enabled: true };
  options.templates.video = 'Sources/{platform}/{title}.md';
  const classifier = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', classifier);
  try {
    await classifyForClipSave(
      options,
      {
        ...payload(),
        markdown: '# video',
        meta: { exportDestination: { kind: 'downloads' } }
      },
      {}
    );
    expect(classifier).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('does not send content to the classifier if the YAML and path do not consume its result', async () => {
  options.classifier = { ...DEFAULT_OPTIONS.classifier, provider: 'openai', enabled: true };
  const classifier = vi.fn<typeof fetch>();
  const sink = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', classifier);
  useTransport(sink);
  try {
    const markdown = '---\ntitle: "Original"\n---\n\nBody';
    await processClipPayload({ ...payload(), markdown, meta: { platform: 'youtube' } });
    expect(classifier).not.toHaveBeenCalled();
    expect(sink.mock.calls[0]?.[1]?.body).toBe(markdown);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('propagates explicit cancellation through the actual processor, route and writer', async () => {
  const request = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => undefined));
  useTransport(request);
  const controller = new AbortController();
  const result = processClipPayload(payload(), { signal: controller.signal }).catch(
    clipProcessingFailureResult
  );
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  controller.abort();
  await expect(result).resolves.toMatchObject({
    outcome: 'unknown',
    failureCategory: 'connection',
    stage: 'attachments'
  });
  expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(150_000);
  expect(request).toHaveBeenCalledOnce();
});

it.each([
  { timeout: true, history: false },
  { timeout: true, history: true },
  { timeout: false, history: false },
  { timeout: false, history: true }
])('bounds a pending native digest and preserves history: %j', async ({ timeout, history }) => {
  const request = vi.fn<typeof fetch>();
  useTransport(request);
  const clip = payload();
  const progress: ClipAttachmentProgress | undefined = history
    ? {
        operationId: 'op_deadline123',
        planId: 'a'.repeat(64),
        storageTarget: 'rest-api',
        phase: 'attachments',
        total: 3,
        confirmed: [{ id: 'one', outputPath: 'one.png' }]
      }
    : undefined;
  clip.meta = { ...clip.meta, attachmentProgress: progress };
  const original = structuredClone(progress);
  let finish = (_result: ArrayBuffer) => {};
  const digest = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(
    () =>
      new Promise<ArrayBuffer>((resolve) => {
        finish = resolve;
      })
  );
  const controller = new AbortController();
  const pending = processClipPayload(clip, { signal: controller.signal }).catch(
    clipProcessingFailureResult
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(digest).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  if (timeout) await vi.advanceTimersByTimeAsync(120_000);
  else controller.abort();
  const failure = await pending;
  expect(failure).toMatchObject({
    outcome: history ? 'unknown' : 'failed',
    stage: 'prepare',
    failureCategory: timeout ? 'timeout' : 'connection'
  });
  if (!('success' in failure)) throw new Error('Expected interrupted preparation');
  expect(failure.attachmentProgress).toEqual(original);
  expect(progress).toEqual(original);
  finish(new ArrayBuffer(32));
  await vi.advanceTimersByTimeAsync(0);
  expect(digest).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(failure.attachmentProgress).toEqual(original);
});

it('local writes stop after the first pending attachment exceeds the operation deadline', async () => {
  options.rest.localFolderId = 'local-deadline-folder';
  const platform = createPreviewPlatformServices();
  platform.fileSystemAccess.queryPermission = () => Promise.resolve('granted');
  let finishFirst = () => {};
  const write = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        })
    )
    .mockResolvedValue(undefined);
  platform.fileSystemAccess.writeFile = write;
  registerService(TOKENS.platformServices, () => platform);
  const pending = processClipPayload(payload()).catch(clipProcessingFailureResult);
  const reply = awaitClipSaveResult(() => pending);
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(150_000);
  await expect(reply).resolves.toMatchObject({
    success: false,
    outcome: 'unknown',
    failureCategory: 'timeout'
  });
  finishFirst();
  await vi.advanceTimersByTimeAsync(0);
  await pending;
  expect(write).toHaveBeenCalledTimes(1);
});

it('local writes reject an already cancelled request without starting a file', async () => {
  const platform = createPreviewPlatformServices();
  platform.fileSystemAccess.queryPermission = () => Promise.resolve('granted');
  const write = vi.fn().mockResolvedValue(undefined);
  platform.fileSystemAccess.writeFile = write;
  registerService(TOKENS.platformServices, () => platform);
  const controller = new AbortController();
  controller.abort();
  const { createVaultWriteSession } =
    await import('../../../src/background/services/obsidianWriter');
  await expect(
    createVaultWriteSession(
      { ...options.rest, localFolderId: 'local-deadline-folder' },
      { signal: controller.signal, deadlineAt: Date.now() - 1 }
    )
  ).rejects.toMatchObject({ name: 'RequestInterruptedError' });
  expect(write).not.toHaveBeenCalled();
});
