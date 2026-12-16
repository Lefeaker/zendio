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
type Field = Span & {
  value: string;
  prominent: boolean;
  address?: string;
  key?: string;
  legacy?: string;
  moved?: string;
};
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
    const link = node.parentElement?.closest('a[href]');
    const address =
      link && normalize(link.textContent ?? '') === normalize(field.textContent ?? '')
        ? link.getAttribute('href')
        : null;
    fields.set(field, { start, end, prominent, value: '', ...(address ? { address } : {}) });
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

function remember(map: Map<string, RecordSpan | null>, key: string, owner: RecordSpan) {
  if (!map.has(key)) map.set(key, owner);
  else if (map.get(key) !== owner) map.set(key, null);
}

type Owners = Map<string, RecordSpan | null>;
function indexLegacy(rows: RecordSpan[], byKey: Owners) {
  const counts: Map<string, number>[] = [];
  for (const { fields } of rows)
    fields.forEach(({ value }, i) => {
      const col = (counts[i] ??= new Map<string, number>());
      col.set(value, (col.get(value) ?? 0) + 1);
    });
  for (const record of rows) {
    const { element, fields } = record;
    let identity = '';
    let before = '';
    let hasTitle = false;
    let complete = !element.parentElement?.closest(selector);
    for (const [i, field] of fields.entries()) {
      // Read r2 as a complete pair only. Never borrow a prefix from another record.
      if (identity && complete) {
        field.legacy = 'r2:' + identity + '-' + (before || '0'.repeat(30));
        remember(byKey, field.legacy, record);
      }
      const count = counts[i]?.get(field.value);
      if (count !== 1) {
        if (count !== rows.length) complete = false;
        continue;
      }
      if (field.prominent && !hasTitle) {
        before = identity;
        identity = '';
        hasTitle = true;
      }
      identity = advance(identity || element.tagName, field.value);
    }
  }
}

const fingerprint = (value: unknown) => sha256Hex(JSON.stringify(value)).slice(0, 30);
const local = (f: Field) => [f.value, f.address ?? ''];
function recordScope(record: RecordSpan, records: Map<Element, RecordSpan>) {
  const path: string[] = [record.element.tagName];
  for (
    let el = record.element.parentElement?.closest(selector);
    el;
    el = el.parentElement?.closest(selector)
  ) {
    const outer = records.get(el);
    path.push(
      fingerprint([el.tagName, outer?.fields.filter((f) => f.end <= record.start).map(local)])
    );
  }
  return fingerprint(path);
}

// An ordinal must enumerate the entire sibling group, in order, with
// identical surrounding text. A lone number or bold heading proves nothing.
function sharedColumns(rows: RecordSpan[]) {
  const excluded = new Set<number>();
  if (rows.length < 2) return excluded;
  rows[0].fields.forEach((field, i) => {
    const uniform = rows.every(
      (r) => r.fields[i]?.value === field.value && r.fields[i]?.address === field.address
    );
    const sequence = /^(\D*)(\d+)(\D*)$/u.exec(field.value);
    const ordinal =
      sequence &&
      rows.every(
        (r, n) =>
          !r.fields[i]?.address &&
          r.fields[i]?.value === sequence[1] + String(Number(sequence[2]) + n) + sequence[3]
      );
    if (uniform || ordinal) excluded.add(i);
  });
  return excluded;
}

function indexLocal(rows: RecordSpan[], records: Map<Element, RecordSpan>, byKey: Owners) {
  const shared = sharedColumns(rows);
  for (const [index, record] of rows.entries()) {
    const scope = recordScope(record, records);
    let full = scope;
    let suffix = scope;
    for (const [i, field] of record.fields.entries()) {
      if (i && (full !== scope || record.element.parentElement?.closest(selector))) {
        // A formerly isolated label can move below a new sibling. Retain
        // every field after the leading metadata, including link targets.
        const secondary = suffix !== scope && !record.fields[0].address ? suffix : undefined;
        field.key =
          'r3:' + full + '-' + (rows.length === 1 && secondary ? secondary : '0'.repeat(30));
        remember(byKey, 'r3:' + full, record);
        if (secondary) {
          remember(byKey, 'label:' + secondary, record);
          if (index > 0) field.moved = secondary;
        }
      }
      if (shared.has(i)) continue;
      const value = JSON.stringify(local(field));
      full = advance(full, value);
      if (i > 0) suffix = advance(suffix, value);
    }
  }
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
  const groups = new Map<Element | null, Map<string, RecordSpan[]>>();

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
    const group = groups.get(element.parentElement) ?? new Map<string, RecordSpan[]>();
    const rows = group.get(element.tagName) ?? [];
    rows.push(record);
    group.set(element.tagName, rows);
    groups.set(element.parentElement, group);

    remember(byKey, key, record);
  }
  for (const group of groups.values())
    for (const rows of group.values()) {
      indexLegacy(rows, byKey);
      indexLocal(rows, records, byKey);
    }
  let snapshot: string | undefined;
  const lookup = (key: string) => {
    if (!key.startsWith('r3:')) return byKey.get(key);
    const exact = key.slice(0, 33);
    return byKey.has(exact) ? byKey.get(exact) : byKey.get('label:' + key.slice(34));
  };
  return {
    at(node: Text) {
      const container = node.parentElement?.closest(selector);
      return container ? records.get(container) : undefined;
    },
    lookup,
    keyAt: (record: RecordSpan, at: number) =>
      record.fields.find((f) => f.start <= at && at < f.end)?.key,
    accepts(record: RecordSpan, at: number, key: string) {
      const field = record.fields.find((f) => f.start <= at && at < f.end);
      if (!field) return false;
      if (key.startsWith('r2:')) return field.legacy === key;
      if (!field.key) return false;
      if (field.key.slice(0, 33) === key.slice(0, 33)) return true;
      return field.moved === key.slice(34);
    },
    snapshot: () => (snapshot ??= 's1:' + sha256Hex(body).slice(3))
  };
}
