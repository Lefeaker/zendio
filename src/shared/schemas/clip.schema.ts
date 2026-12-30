import { z } from 'zod';
import {
  isLegacyDataUrlForMimeType,
  isValidLegacyAttachmentDataUrl,
  isValidSerializedClipAttachmentBinaryContent
} from '../attachments/clipAttachmentBinary';
import { hasUnresolvedClipAttachmentReferences } from '../attachments/clipAttachmentReferences';
import { ClassificationResultSchema } from './classification.schema';
import { AppErrorSchema } from './error.schema';
import { ClipAttachmentProgressSchema } from '../types/clipResult';
import {
  isClipResultWithinTransportBudget,
  MAX_CLIP_ATTACHMENT_COUNT,
  MAX_CLIP_ATTACHMENT_ENCODED_LENGTH
} from '../attachments/clipPayloadBudget';

const MAX_META_STRING_LENGTH = 4096;
const MAX_PREVIEW_LENGTH = 512;

const BoundedMetaStringSchema = z.string().max(MAX_META_STRING_LENGTH);
const NonNegativeIntegerSchema = z.number().int().nonnegative();

const ClipAttachmentBaseSchema = z
  .object({
    id: z.string().min(1).max(256),
    fileName: z.string().min(1).max(512),
    mimeType: z.string().min(1).max(128),
    capturedAt: NonNegativeIntegerSchema.optional()
  })
  .strip();

const SerializedClipAttachmentBinaryContentSchema = z
  .object({
    encoding: z.literal('base64'),
    data: z.string().min(1).max(MAX_CLIP_ATTACHMENT_ENCODED_LENGTH),
    byteLength: NonNegativeIntegerSchema
  })
  .strip()
  .refine(isValidSerializedClipAttachmentBinaryContent, 'CLIP_ATTACHMENT_INVALID_BINARY');

const LegacyClipAttachmentSchema = ClipAttachmentBaseSchema.extend({
  dataUrl: z.string().min(1).max(MAX_CLIP_ATTACHMENT_ENCODED_LENGTH)
}).superRefine((attachment, context) => {
  if (!isLegacyDataUrlForMimeType(attachment.dataUrl, attachment.mimeType)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'CLIP_ATTACHMENT_DATA_URL_MIME_MISMATCH',
      path: ['dataUrl']
    });
  } else if (!isValidLegacyAttachmentDataUrl(attachment.dataUrl, attachment.mimeType)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'CLIP_ATTACHMENT_INVALID_BINARY',
      path: ['dataUrl']
    });
  }
});

const BinaryClipAttachmentSchema = ClipAttachmentBaseSchema.extend({
  content: SerializedClipAttachmentBinaryContentSchema
});

const ClipAttachmentSchema = z.union([LegacyClipAttachmentSchema, BinaryClipAttachmentSchema]);

export const ClipAttachmentsSchema = z
  .array(ClipAttachmentSchema)
  .max(MAX_CLIP_ATTACHMENT_COUNT)
  .superRefine((attachments, context) => {
    const ids = new Set<string>();
    attachments.forEach((attachment, index) => {
      if (ids.has(attachment.id))
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'CLIP_ATTACHMENT_DUPLICATE_ID',
          path: [index, 'id']
        });
      ids.add(attachment.id);
    });
  });

const previewKey = z
  .string()
  .regex(/^(?:auto|manual):[a-f0-9]{64}$/u)
  .optional();
export const PreviewRoutingInputSchema = z
  .object({
    url: z.string().max(65536),
    domain: BoundedMetaStringSchema,
    title: z.string().max(65536),
    content: z.string().max(2000),
    type: z.enum(['article', 'ai_chat'])
  })
  .strip();
const confirmation = {
  previewKey,
  directoryKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  routingInput: PreviewRoutingInputSchema.optional()
};
const ExportDestinationSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('downloads') }).strip(),
    z.object({ kind: z.literal('primary-vault'), ...confirmation }).strip(),
    z
      .object({
        kind: z.literal('vault'),
        vaultId: z.string().min(1).max(256).optional(),
        ...confirmation
      })
      .strip()
  ])
  .optional();

export const ClipMetaSchema = z
  .object({
    attachmentProgress: ClipAttachmentProgressSchema.optional(),
    pathTimestamp: NonNegativeIntegerSchema.max(8_640_000_000_000_000).optional(),
    exportStartedAt: NonNegativeIntegerSchema.max(8_640_000_000_000_000).optional(),
    operationId: z
      .string()
      .regex(/^op_[a-z0-9]{6,24}$/u)
      .optional(),
    url: BoundedMetaStringSchema.optional(),
    domain: BoundedMetaStringSchema.optional(),
    platform: BoundedMetaStringSchema.optional(),
    sourceUrl: BoundedMetaStringSchema.optional(),
    resolvedUrl: BoundedMetaStringSchema.optional(),
    clippedAtISO: BoundedMetaStringSchema.optional(),
    fragmentUrl: BoundedMetaStringSchema.optional(),
    hasComment: z.boolean().optional(),
    selectedTextPreview: z.string().max(MAX_PREVIEW_LENGTH).optional(),
    model: BoundedMetaStringSchema.optional(),
    messageCount: NonNegativeIntegerSchema.optional(),
    createdAt: BoundedMetaStringSchema.optional(),
    readerMode: z.boolean().optional(),
    exportMode: z.enum(['highlights', 'full']).optional(),
    highlightCount: NonNegativeIntegerSchema.optional(),
    commentCount: NonNegativeIntegerSchema.optional(),
    fragmentUrls: z.array(BoundedMetaStringSchema).max(200).optional(),
    captureCount: NonNegativeIntegerSchema.optional(),
    timestampCount: NonNegativeIntegerSchema.optional(),
    fragmentCount: NonNegativeIntegerSchema.optional(),
    storageKey: z.string().min(1).max(512).optional(),
    attachments: ClipAttachmentsSchema.optional(),
    exportDestination: ExportDestinationSchema
  })
  .strip();

/**
 * Clip payload schema used across the clip boundary.
 * Only `markdown` is required; everything else remains optional.
 */
export const ClipPayloadSchema = z
  .object({
    markdown: z.string().min(1),
    title: z.string().optional(),
    type: z.string().optional(),
    meta: ClipMetaSchema.optional()
  })
  .strip()
  .superRefine((payload, context) => {
    if (!isClipResultWithinTransportBudget(payload)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'CLIP_PAYLOAD_TOO_LARGE' });
    }
    if (hasUnresolvedClipAttachmentReferences(payload.markdown, payload.meta?.attachments ?? [])) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'CLIP_ATTACHMENT_REFERENCE_MISSING',
        path: ['markdown']
      });
    }
  });

/**
 * ClipProcessingResult Schema
 * 解决 src/background/application/clipProcessor.ts:40 的 any 类型问题
 */
export const ClipProcessingResultSchema = z.object({
  filePath: z.string(),
  restVault: z.string(),
  destination: z.enum(['vault', 'downloads']).optional(),
  storageTarget: z.enum(['local-folder', 'rest-api', 'downloads']),
  localFolderName: z.string().optional(),
  fallbackReason: z
    .enum(['permission-denied', 'folder-missing', 'unsupported', 'write-preflight-failed'])
    .optional(),
  classification: ClassificationResultSchema,
  vaultName: z.string().optional(),
  classificationWarning: AppErrorSchema.optional()
});

export type ClipProcessingResult = z.infer<typeof ClipProcessingResultSchema>;
export type ClipPayloadShape = z.infer<typeof ClipPayloadSchema>;
