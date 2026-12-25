import { updateVideoDraftPath as updateDraft } from './productionStitchVideoDraftState';

type DraftFieldValue = string | number | boolean | null | undefined;

// Preserve the original input contract while keeping one implementation of the five fields.
export const updateVideoDraftPath = updateDraft<DraftFieldValue>;
