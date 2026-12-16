import { sha256Hex } from '@shared/sessionDrafts/pageIdentity';
// A section can contain several independent records with bold labels.
// Compare the preceding block even when the sentence itself is unique.
export function blockContext(
  segments: { node: Text; start: number; end: number }[],
  body: string,
  offset: number,
  section: { start: number },
  previous?: string
) {
  const index = segments.findIndex((s) => s.end > offset);
  const block = segments[index]?.node.parentElement?.closest('p,li,td,th,blockquote,div');
  let start = offset;
  for (let i = index; i >= 0 && block?.contains(segments[i].node); i--) start = segments[i].start;
  const preceding = body.slice(Math.max(section.start, start - 80), start).trim();
  const label = segments[index - 1]?.node.parentElement?.closest('strong,b');
  const legacy = () => sha256Hex(JSON.stringify([preceding, label?.textContent?.trim() ?? '']));
  // Ignore preambles before the label and never borrow another record’s label.
  const record = block?.closest('section,li,tr,article');
  for (let i = index - 1; i >= 0; i--) {
    const segment = segments[i];
    if (segment.start < section.start || (record && !record.contains(segment.node))) break;
    if (segment.start >= start) continue;
    const label = segment.node.parentElement?.closest('strong,b');
    if (!label) continue;
    const container = label.closest('p,li,td,th,div');
    const key = label.textContent?.trim();
    if (key && container?.textContent?.trim() === key) {
      // Only accept the older 80-character digest if it included the full
      // identifying label. A matching tail alone could belong to another record.
      if (previous && segment.end - key.length >= start - 80 && previous === legacy())
        return previous;
      return sha256Hex(
        JSON.stringify(['record', key, body.slice(Math.max(segment.end, start - 80), start).trim()])
      );
    }
  }
  return legacy();
}

// Index distinct fields before the selection. A unique position is not
// sufficient when another field identifies the subject of a measurement.
type Span = { start: number; end: number };
type Field = Span & { value: string; prominent: boolean; key?: string };
type RecordSpan = Span & {
  element: Element;
  fields: Field[];
  key: string;
  label: string;
  labelEnd: number;
};
const selector = 'section,li,tr';
const normalize = (text: string) => text.trim().replace(/\s+/gu, ' ');

function fieldsIn(element: Element, parts: (Span & { node: Text })[], body: string) {
  const fields = new Map<Element, Field>();
  for (const { node, start, end } of parts) {
    let field = node.parentElement?.closest('p,th,td,h1,h2,h3,h4,h5,h6,dt,div');
    if (!field || !element.contains(field)) {
      // Direct inline children can label a record without a paragraph.
      field = node.parentElement;
      while (field && field !== element && field.parentElement !== element)
        field = field.parentElement;
    }
    if (!field || field === element) continue;
    const current = fields.get(field);
    if (current) {
      current.end = end;
      continue;
    }
    if (!node.data.trim()) continue;
    const label = node.parentElement?.closest('b,strong,th,h1,h2,h3,h4,h5,h6,dt');
    const prominent =
      !!label && normalize(label.textContent ?? '') === normalize(field.textContent ?? '');
    fields.set(field, { start, end, prominent, value: '' });
  }
  return Array.from(fields.values(), (field) => ({
    ...field,
    value: normalize(body.slice(field.start, field.end))
  }));
}

// Keep the existing 64-character field. The two digests separate the
// subject from any leading metadata. Neither part contains page text.
const advance = (prefix: string, value: string) =>
  sha256Hex(JSON.stringify([prefix, value])).slice(0, 30);
const subject = (key: string) => key.slice(0, 33);
const prefix = (key: string) => key.slice(34);
function remember(map: Map<string, RecordSpan | null>, key: string, owner: RecordSpan) {
  if (!map.has(key)) map.set(key, owner);
  else if (map.get(key) !== owner) map.set(key, null);
}

export function indexRecords(segments: (Span & { node: Text })[], body: string) {
  const parts = new Map<Element, typeof segments>();
  for (const segment of segments) {
    const el = segment.node.parentElement?.closest(selector);
    if (!el) continue;
    const list = parts.get(el) ?? [];
    list.push(segment);
    parts.set(el, list);
  }
  const records = new Map<Element, RecordSpan>();
  const byKey = new Map<string, RecordSpan | null>();
  const prefixes = new Map<string, RecordSpan | null>();
  const columns = new Map<Element | null, Map<string, number>>();
  for (const [element, list] of parts) {
    const fields = fieldsIn(element, list, body);
    const first = fields[0];
    const label = first?.value ?? '';
    const key = 'r1:' + sha256Hex(JSON.stringify([element.tagName, label])).slice(3);
    const record = {
      element,
      fields,
      key,
      label,
      labelEnd: first?.end ?? list[0].start,
      start: list[0].start,
      end: list[list.length - 1].end
    };
    records.set(element, record);
    remember(byKey, key, record);
    const counts = columns.get(element.parentElement) ?? new Map<string, number>();
    fields.forEach(({ value }, i) => {
      const k = JSON.stringify([element.tagName, i, value]);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    });
    columns.set(element.parentElement, counts);
  }
  for (const record of records.values()) {
    const { element, fields } = record;
    const counts = columns.get(element.parentElement);
    let identity = '';
    let before = '';
    let hasTitle = false;
    for (const [i, field] of fields.entries()) {
      // Only completed fields count. Common captions and repeated
      // explanations carry no evidence, even when typeset in bold.
      if (identity) {
        field.key = 'r2:' + identity + '-' + (before || '0'.repeat(30));
        remember(byKey, subject(field.key), record);
        if (before) remember(prefixes, prefix(field.key), record);
      }
      if (
        i === fields.length - 1 ||
        counts?.get(JSON.stringify([element.tagName, i, field.value])) !== 1
      )
        continue;
      if (field.prominent && !hasTitle) {
        before = identity;
        identity = '';
        hasTitle = true;
      }
      identity = advance(identity || element.tagName, field.value);
    }
  }
  let snapshot: string | undefined;
  return {
    at(node: Text) {
      const container = node.parentElement?.closest(selector);
      return container ? records.get(container) : undefined;
    },
    lookup: (key: string) => byKey.get(key.startsWith('r2:') ? subject(key) : key),
    keyAt: (record: RecordSpan, at: number) =>
      record.fields.find((f) => f.start <= at && at < f.end)?.key,
    accepts(record: RecordSpan, at: number, key: string) {
      const candidate = this.keyAt(record, at);
      if (!candidate || subject(candidate) !== subject(key)) return false;
      if (candidate === key) return true;
      // A moved label may change slots only when the former slot still
      // exists on another record. A lone replacement is not a reorder.
      const former = prefixes.get(prefix(key));
      return (
        !!former &&
        former !== record &&
        former.element.parentElement === record.element.parentElement &&
        prefixes.get(prefix(candidate)) === record
      );
    },
    snapshot: () => (snapshot ??= 's1:' + sha256Hex(body).slice(3))
  };
}
