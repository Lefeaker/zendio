import { FILE_NAME_SEGMENT_LIMIT, truncateFileNamePart } from './fileName';

export class NotePathTemplateError extends Error {
  readonly failureCategory = 'validation';
  constructor() {
    super('NOTE_PATH_SEGMENT_TOO_LONG');
    this.name = 'NotePathTemplateError';
  }
}

/** Fit title substitutions inside each complete segment, leaving literals/date tokens intact. */
export function populateNotePathTemplate(
  template: string,
  values: Record<string, string>,
  titleSuffix = ''
): string {
  return template
    .split(/([/\\])/u)
    .map((segment) => {
      const parts: { value: string; token?: string }[] = [];
      let offset = 0;
      for (const match of segment.matchAll(/\{(\w+)\}/gu)) {
        parts.push({ value: segment.slice(offset, match.index) });
        const token = match[1];
        parts.push(
          Object.prototype.hasOwnProperty.call(values, token)
            ? { value: values[token] ?? '', token }
            : { value: match[0] }
        );
        offset = match.index + match[0].length;
      }
      parts.push({ value: segment.slice(offset) });
      const flexible = (part: { token?: string }) =>
        part.token === 'title' || part.token === 'slug';
      let count = parts.filter(flexible).length;
      let available =
        FILE_NAME_SEGMENT_LIMIT -
        parts
          .filter((part) => !flexible(part))
          .reduce((length, part) => length + part.value.length, 0);
      if (available < 0) throw new NotePathTemplateError();
      return parts
        .map((part) => {
          if (!flexible(part)) return part.value;
          const budget = Math.floor(available / count--);
          const suffix =
            part.token === 'slug' ? titleSuffix.toLowerCase().replace(/\s+/g, '-') : titleSuffix;
          const preserve = suffix && part.value.endsWith(suffix) ? suffix : '';
          if (preserve.length > budget) throw new NotePathTemplateError();
          const stem = preserve ? part.value.slice(0, -preserve.length) : part.value;
          const fitted =
            part.value.length <= budget
              ? part.value
              : truncateFileNamePart(stem, budget - preserve.length) + preserve;
          available -= fitted.length;
          return fitted;
        })
        .join('');
    })
    .join('');
}
