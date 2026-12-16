import { describe, expect, it } from 'vitest';

import type { ClipPayload } from '../../../src/shared/types';
import type { VideoScreenshotAttachmentOptions } from '../../../src/shared/types/options';
import type { SerializedClipAttachmentContent } from '../../../src/shared/attachments/clipAttachmentBinary';

const screenshotAttachmentDefaults: VideoScreenshotAttachmentOptions = {
  locationTemplate: './assets/${noteFileName}',
  fileNameTemplate: "file-${date:{momentJsFormat:'YYYYMMDDHHmmssSSS'}}.jpg",
  markdownUrlFormat: ''
};

const baseAttachment = {
  id: 'shot-1',
  fileName: 'file-20260606112233444.jpg',
  mimeType: 'image/jpeg',
  dataUrl: 'data:image/jpeg;base64,YWFh'
};
const baseLegacyContent: SerializedClipAttachmentContent = {
  kind: 'legacyDataUrl',
  dataUrl: baseAttachment.dataUrl
};
const base64Attachment = {
  id: 'shot-2',
  fileName: 'capture-base64.jpg',
  mimeType: 'image/jpeg',
  content: {
    encoding: 'base64',
    data: 'YmFy',
    byteLength: 3
  }
} satisfies {
  id: string;
  fileName: string;
  mimeType: string;
  content: {
    encoding: 'base64';
    data: string;
    byteLength: number;
  };
};

function createPayload(overrides: Partial<ClipPayload> = {}): ClipPayload {
  return {
    markdown: '# video\n![Screenshot](aiob-attachment:shot-1)',
    title: 'Video Note',
    type: 'video',
    meta: {
      url: 'https://youtube.com/watch?v=1',
      attachments: [baseAttachment]
    },
    ...overrides
  };
}

describe('prepareVideoClipAttachments', () => {
  it('keeps literal examples unchanged even when their ID also belongs to a real attachment', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');
    const marker = '![Screenshot](aiob-attachment:shot-1)';
    const literal = [
      `Use \`${marker}\` in a producer.`,
      `~~~markdown\n${marker}\n~~~`,
      `[documentation](https://example.com "${marker}")`,
      `<https://example.com/${marker}>`,
      `[documentation]: https://example.com "${marker}"`
    ].join('\n\n');
    const withoutAttachments = prepareVideoClipAttachments({
      payload: createPayload({ markdown: literal, meta: {} }),
      notePath: 'Videos/Test.md',
      destination: 'vault'
    });
    expect(withoutAttachments).toEqual({ markdown: literal, attachments: [] });
    const withAttachment = prepareVideoClipAttachments({
      payload: createPayload({ markdown: `${literal}\n\n${marker}` }),
      notePath: 'Videos/Test.md',
      destination: 'vault'
    });
    expect(withAttachment.markdown).toBe(
      `${literal}\n\n![Screenshot](assets/Test/file-20260606112233444.jpg)`
    );
    expect(withAttachment.attachments).toHaveLength(1);
    expect(() =>
      prepareVideoClipAttachments({
        payload: createPayload({ markdown: `${literal}\n\n![Missing](aiob-attachment:missing)` }),
        notePath: 'Videos/Test.md',
        destination: 'vault'
      })
    ).toThrow('CLIP_ATTACHMENT_REFERENCE_MISSING');
  });

  it('preserves current default vault behavior for video screenshots', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: screenshotAttachmentDefaults
    });

    expect(result.markdown).toBe('# video\n![Screenshot](assets/Test/file-20260606112233444.jpg)');
    expect(result.attachments).toHaveLength(1);
    expect(result.attachments[0]).toEqual({
      id: 'shot-1',
      fileName: 'file-20260606112233444.jpg',
      mimeType: 'image/jpeg',
      content: baseLegacyContent,
      outputPath: 'Videos/assets/Test/file-20260606112233444.jpg',
      markdownPath: 'assets/Test/file-20260606112233444.jpg',
      markdownUrl: 'assets/Test/file-20260606112233444.jpg'
    });
    expect(result.attachments[0]).not.toHaveProperty('dataUrl');
  });

  it('supports custom vault-relative screenshot locations', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './attachments/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: ''
      }
    });

    expect(result.markdown).toBe(
      '# video\n![Screenshot](attachments/Test/file-20260606112233444.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'Videos/attachments/Test/file-20260606112233444.jpg',
        markdownPath: 'attachments/Test/file-20260606112233444.jpg',
        markdownUrl: 'attachments/Test/file-20260606112233444.jpg'
      })
    ]);
  });

  it('supports custom root-relative screenshot locations from the vault root', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: 'attachments/video/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: ''
      }
    });

    expect(result.markdown).toBe(
      '# video\n![Screenshot](../attachments/video/Test/file-20260606112233444.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'attachments/video/Test/file-20260606112233444.jpg',
        markdownPath: '../attachments/video/Test/file-20260606112233444.jpg',
        markdownUrl: '../attachments/video/Test/file-20260606112233444.jpg'
      })
    ]);
  });

  it('uses markdownUrlFormat only for placeholder replacement', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './assets/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat:
          'obsidian://vault/${generatedAttachmentFilePath}?file=${generatedAttachmentFileName}'
      }
    });

    expect(result.markdown).toBe(
      '# video\n![Screenshot](obsidian://vault/Videos/assets/Test/file-20260606112233444.jpg?file=file-20260606112233444.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'Videos/assets/Test/file-20260606112233444.jpg',
        markdownPath: 'assets/Test/file-20260606112233444.jpg',
        markdownUrl:
          'obsidian://vault/Videos/assets/Test/file-20260606112233444.jpg?file=file-20260606112233444.jpg'
      })
    ]);
  });

  it('supports structured base64 attachment content for configured planning and markdown replacement', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload({
        markdown: '# video\n![Screenshot](aiob-attachment:shot-2)',
        meta: {
          url: 'https://youtube.com/watch?v=1',
          attachments: [base64Attachment]
        }
      }),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './attachments/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat:
          'obsidian://vault/${generatedAttachmentFilePath}?file=${generatedAttachmentFileName}'
      }
    });

    expect(result.markdown).toBe(
      '# video\n![Screenshot](obsidian://vault/Videos/attachments/Test/capture-base64.jpg?file=capture-base64.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        id: 'shot-2',
        fileName: 'capture-base64.jpg',
        mimeType: 'image/jpeg',
        content: {
          kind: 'base64',
          binary: {
            encoding: 'base64',
            data: 'YmFy',
            byteLength: 3
          }
        },
        outputPath: 'Videos/attachments/Test/capture-base64.jpg',
        markdownPath: 'attachments/Test/capture-base64.jpg',
        markdownUrl:
          'obsidian://vault/Videos/attachments/Test/capture-base64.jpg?file=capture-base64.jpg'
      })
    ]);
    expect(result.attachments[0]).not.toHaveProperty('dataUrl');
  });

  it('falls back to the computed markdown path when markdownUrlFormat resolves to a full embed', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './attachments/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: '![Screenshot](${generatedAttachmentFilePath})'
      }
    });

    expect(result.markdown).toBe(
      '# video\n![Screenshot](attachments/Test/file-20260606112233444.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'Videos/attachments/Test/file-20260606112233444.jpg',
        markdownPath: 'attachments/Test/file-20260606112233444.jpg',
        markdownUrl: 'attachments/Test/file-20260606112233444.jpg'
      })
    ]);
  });

  it('falls back to the legacy-compatible default when the template is malformed', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './assets/${noteFileName}',
        fileNameTemplate: "file-${date:{format:'YYYYMMDD'}}.jpg",
        markdownUrlFormat: ''
      }
    });

    expect(result.markdown).toBe('# video\n![Screenshot](assets/Test/file-20260606112233444.jpg)');
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'Videos/assets/Test/file-20260606112233444.jpg',
        markdownPath: 'assets/Test/file-20260606112233444.jpg'
      })
    ]);
  });

  it('falls back to the legacy-compatible default when the template uses an unsupported token', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './assets/${unknownToken}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: ''
      }
    });

    expect(result.markdown).toBe('# video\n![Screenshot](assets/Test/file-20260606112233444.jpg)');
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'Videos/assets/Test/file-20260606112233444.jpg',
        markdownPath: 'assets/Test/file-20260606112233444.jpg'
      })
    ]);
  });

  it('disambiguates duplicate generated attachment names', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload({
        markdown: '# video\n![First](aiob-attachment:shot-1)\n![Second](aiob-attachment:shot-2)',
        meta: {
          url: 'https://youtube.com/watch?v=1',
          attachments: [
            {
              ...baseAttachment,
              fileName: 'capture.jpg'
            },
            {
              ...baseAttachment,
              id: 'shot-2',
              fileName: 'capture.jpg',
              dataUrl: 'data:image/jpeg;base64,YmJi'
            }
          ]
        }
      }),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './assets/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: ''
      }
    });

    expect(result.markdown).toBe(
      '# video\n![First](assets/Test/capture.jpg)\n![Second](assets/Test/capture-2.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'Videos/assets/Test/capture.jpg',
        markdownPath: 'assets/Test/capture.jpg'
      }),
      expect.objectContaining({
        outputPath: 'Videos/assets/Test/capture-2.jpg',
        markdownPath: 'assets/Test/capture-2.jpg'
      })
    ]);
  });

  it('rejects legacy attachments whose dataUrl mime type does not match the declared mime type', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    expect(() =>
      prepareVideoClipAttachments({
        payload: createPayload({
          meta: {
            url: 'https://youtube.com/watch?v=1',
            attachments: [
              {
                ...baseAttachment,
                mimeType: 'image/png'
              }
            ]
          }
        }),
        notePath: 'Videos/Test.md',
        destination: 'vault',
        screenshotAttachmentOptions: screenshotAttachmentDefaults
      })
    ).toThrow('CLIP_ATTACHMENT_DATA_URL_MIME_MISMATCH');
  });

  it('keeps non-video attachments on the legacy path logic and no-ops when attachments are missing', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const nonVideoResult = prepareVideoClipAttachments({
      payload: createPayload({
        type: 'article'
      }),
      notePath: 'Articles/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: {
        locationTemplate: './attachments/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: 'obsidian://vault/${generatedAttachmentFilePath}'
      }
    });

    expect(nonVideoResult.markdown).toBe(
      '# video\n![Screenshot](assets/Test/file-20260606112233444.jpg)'
    );
    expect(nonVideoResult.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'Articles/assets/Test/file-20260606112233444.jpg',
        markdownPath: 'assets/Test/file-20260606112233444.jpg',
        markdownUrl: 'assets/Test/file-20260606112233444.jpg'
      })
    ]);

    const noAttachmentResult = prepareVideoClipAttachments({
      payload: createPayload({
        markdown: '# video\nNo screenshot markers here.',
        meta: {
          url: 'https://youtube.com/watch?v=1'
        }
      }),
      notePath: 'Videos/Test.md',
      destination: 'vault',
      screenshotAttachmentOptions: screenshotAttachmentDefaults
    });

    expect(noAttachmentResult).toEqual({
      markdown: '# video\nNo screenshot markers here.',
      attachments: []
    });
  });

  it('keeps non-video downloads attachments on the legacy path logic even when video templates are present', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload({
        type: 'article',
        markdown: '# article\n![First](aiob-attachment:shot-1)\n![Second](aiob-attachment:shot-2)',
        meta: {
          url: 'https://example.com/articles/1',
          attachments: [
            {
              ...baseAttachment,
              fileName: 'capture.jpg'
            },
            {
              ...baseAttachment,
              id: 'shot-2',
              fileName: 'capture.jpg',
              dataUrl: 'data:image/jpeg;base64,YmJi'
            }
          ]
        }
      }),
      notePath: 'Articles/Deep/article-note.md',
      destination: 'downloads',
      screenshotAttachmentOptions: {
        locationTemplate: 'attachments/video/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat:
          'obsidian://vault/${generatedAttachmentFilePath}?file=${generatedAttachmentFileName}'
      }
    });

    expect(result.markdown).toBe(
      '# article\n![First](article-note/capture.jpg)\n![Second](article-note/capture-2.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'article-note/capture.jpg',
        markdownPath: 'article-note/capture.jpg',
        markdownUrl: 'article-note/capture.jpg'
      }),
      expect.objectContaining({
        outputPath: 'article-note/capture-2.jpg',
        markdownPath: 'article-note/capture-2.jpg',
        markdownUrl: 'article-note/capture-2.jpg'
      })
    ]);
  });

  it('keeps configured downloads paths aligned with the markdown path', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');

    const result = prepareVideoClipAttachments({
      payload: createPayload(),
      notePath: 'video-note.md',
      destination: 'downloads',
      screenshotAttachmentOptions: {
        locationTemplate: 'attachments/video/${noteFileName}',
        fileNameTemplate: '${originalAttachmentFileName}',
        markdownUrlFormat: ''
      }
    });

    expect(result.markdown).toBe(
      '# video\n![Screenshot](attachments/video/video-note/file-20260606112233444.jpg)'
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({
        outputPath: 'attachments/video/video-note/file-20260606112233444.jpg',
        markdownPath: 'attachments/video/video-note/file-20260606112233444.jpg',
        markdownUrl: 'attachments/video/video-note/file-20260606112233444.jpg'
      })
    ]);
  });
});

describe('attachment reference integrity', () => {
  it('carries generated token provenance through duplicate planning for native filename rendering', async () => {
    const { prepareVideoClipAttachments } =
      await import('../../../src/background/application/videoScreenshotAttachmentPlanner');
    const { renderAttachmentMarkdownUrl } =
      await import('../../../src/shared/attachments/videoScreenshotAttachmentTemplates');
    const result = prepareVideoClipAttachments({
      payload: createPayload({
        markdown: '![First](aiob-attachment:shot-1)\n![Second](aiob-attachment:shot-2)',
        meta: { attachments: [baseAttachment, { ...baseAttachment, id: 'shot-2' }] }
      }),
      notePath: 'note.md',
      destination: 'downloads',
      screenshotAttachmentOptions: {
        locationTemplate: 'shot.jpg',
        fileNameTemplate: 'shot.jpg',
        markdownUrlFormat:
          'obsidian://vault/${generatedAttachmentFilePath}?file=pre-${generatedAttachmentFileName}.cache&keep=shot.jpg'
      }
    });
    const second = result.attachments[1];
    if (!second) throw new Error('Missing planned second attachment');
    expect(second.outputPath).toBe('shot.jpg/shot-2.jpg');
    expect(result.markdown).toContain(
      '![Second](obsidian://vault/shot.jpg/shot-2.jpg?file=pre-shot-2.jpg.cache&keep=shot.jpg)'
    );
    expect(
      renderAttachmentMarkdownUrl(second, {
        generatedFileName: 'shot-2%20%281%29.jpg',
        generatedAttachmentFilePath: 'shot.jpg/shot-2%20%281%29.jpg',
        markdownPath: 'shot.jpg/shot-2 (1).jpg'
      })
    ).toBe(
      'obsidian://vault/shot.jpg/shot-2%20%281%29.jpg?file=pre-shot-2%20%281%29.jpg.cache&keep=shot.jpg'
    );
  });

  it.each<'vault' | 'downloads'>(['vault', 'downloads'])(
    'encodes default links independently of physical %s paths and matches exact IDs',
    async (destination) => {
      const { prepareVideoClipAttachments } =
        await import('../../../src/background/application/videoScreenshotAttachmentPlanner');
      const result = prepareVideoClipAttachments({
        payload: {
          markdown: '![A](aiob-attachment:a)\n![AB](aiob-attachment:ab)',
          meta: {
            attachments: ['a', 'ab'].map((id) => ({
              id,
              fileName: `${id} #50% (截图).jpg`,
              mimeType: 'image/jpeg',
              dataUrl: 'data:image/jpeg;base64,YQ=='
            }))
          }
        },
        notePath: 'Videos/Review #50% (中文).md',
        destination
      });
      for (const attachment of result.attachments) {
        const url = new URL(attachment.markdownUrl, 'https://example.invalid/Videos/');
        expect(url.hash).toBe('');
        expect(url.search).toBe('');
        expect(attachment.markdownUrl).not.toMatch(/[ #()]/u);
        expect(decodeURIComponent(attachment.markdownUrl)).toBe(attachment.markdownPath);
        expect(attachment.outputPath).toContain('#50% (');
        expect(result.markdown).toContain(`](${attachment.markdownUrl})`);
      }
      expect(result.markdown).not.toContain('aiob-attachment:');
    }
  );
});

it('keeps local collision renames within the planned directory and links the allocated file', async () => {
  const { prepareVideoClipAttachments } =
    await import('../../../src/background/application/videoScreenshotAttachmentPlanner');
  const { confirmedPathMatches, resolveWrittenAttachmentLinks } =
    await import('../../../src/background/application/writtenAttachmentLinks');
  const payload = createPayload();
  const plan = prepareVideoClipAttachments({
    payload,
    notePath: 'Videos/Test.md',
    destination: 'vault'
  });
  const item = plan.attachments[0];
  const path = 'Videos/assets/Test/file-20260606112233444 (1).jpg';
  expect(confirmedPathMatches(item, path, 'local-folder')).toBe(true);
  expect(confirmedPathMatches(item, path, 'rest-api')).toBe(false);
  expect(
    confirmedPathMatches(item, 'Videos/other/file-20260606112233444 (1).jpg', 'local-folder')
  ).toBe(false);
  expect(resolveWrittenAttachmentLinks(payload.markdown, plan, [{ outputPath: path }])).toContain(
    'assets/Test/file-20260606112233444%20%281%29.jpg'
  );
  expect(plan.markdown).toContain('file-20260606112233444.jpg');
});
