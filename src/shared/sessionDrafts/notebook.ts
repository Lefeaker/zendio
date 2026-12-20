import { z } from 'zod';

// Decoding auxiliary fields must not invalidate otherwise readable user text.
export const notebookMetadataSchema = z
  .object({
    inlineMarks: z
      .array(z.tuple([z.string(), z.number().int().nonnegative()]))
      .optional()
      .catch([]),
    reader: z.literal(true).optional(),
    pasteFailed: z.literal(true).optional(),
    detached: z.literal(true).optional(),
    limited: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).optional()
  })
  .optional()
  .catch(({ input }) => ({
    detached: true,
    ...(input && typeof input === 'object' && 'pasteFailed' in input && input.pasteFailed === true
      ? { pasteFailed: true as const }
      : {}),
    ...(input && typeof input === 'object' && 'reader' in input && input.reader === true
      ? { reader: true as const }
      : {})
  }))
  .transform(
    (value) =>
      value && {
        ...(value.inlineMarks ? { inlineMarks: value.inlineMarks } : {}),
        ...(value.reader ? { reader: true as const } : {}),
        ...(value.detached ? { detached: true as const } : {}),
        ...(value.pasteFailed ? { pasteFailed: true as const } : {}),
        ...(value.limited ? { limited: value.limited } : {})
      }
  );

export type NotebookMeta = NonNullable<z.output<typeof notebookMetadataSchema>>;
export type InlineMarks = NonNullable<NotebookMeta['inlineMarks']>;
/** An absent base denotes pre-editor drafts, where notebook was an appended note. */
export interface NotebookDraft {
  notebookMeta?: NotebookMeta | undefined;
  notebookFootnotes?: string[] | undefined;
  notebook?: string | undefined;
  notebookBase?: string | undefined;
}

export const notebookPayloadSchema = z.object({
  notebook: z.string().optional(),
  notebookBase: z.string().optional().catch(undefined),
  notebookBaseParts: z
    .array(z.union([z.string(), z.tuple([z.number(), z.number()])]))
    .optional()
    .catch([]),
  notebookFootnotes: z.array(z.string()).optional().catch(undefined),
  notebookMeta: notebookMetadataSchema
});
export interface StoredNotebook {
  notebookMeta?: NotebookMeta;
  notebook?: string;
  notebookBase?: string;
  notebookBaseParts?: (string | [number, number])[];
  notebookFootnotes?: string[];
}
