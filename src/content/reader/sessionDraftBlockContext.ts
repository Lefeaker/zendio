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

// Reuse the fixed-width block field. Legacy SHA-256 hex digests cannot
// collide with the version tags and never count as record evidence.
type Span = { start: number; end: number };
type RecordSpan = Span & { key: string; label: string; labelEnd: number };

export function indexRecords(segments: (Span & { node: Text })[], body: string) {
  const records = new Map<Element, RecordSpan>();
  const byKey = new Map<string, RecordSpan | null>();
  const selector = 'section,li,tr';
  for (const { node, start, end } of segments) {
    const container = node.parentElement?.closest(selector);
    if (!container) continue;
    const existing = records.get(container);
    if (existing) {
      existing.end = end;
      continue;
    }
    if (!node.data.trim()) continue;
    // Only a separate leading field can name the record. Never include
    // the selected measurement or a following shared caption in the key.
    const field = node.parentElement?.closest('p,th,td,h1,h2,h3,h4,h5,h6,dt,div');
    const label =
      field && field !== container && container.contains(field)
        ? (field.textContent?.trim() ?? '')
        : '';
    const key =
      'r1:' + sha256Hex(JSON.stringify([container.tagName, label.replace(/\s+/gu, ' ')])).slice(3);
    const record = { start, end, key, label, labelEnd: start + (field?.textContent?.length ?? 0) };
    records.set(container, record);
    byKey.set(key, byKey.has(key) ? null : record);
  }
  let snapshot: string | undefined;
  return {
    at(node: Text) {
      const container = node.parentElement?.closest(selector);
      return container ? records.get(container) : undefined;
    },
    lookup: (key: string) => byKey.get(key),
    snapshot: () => (snapshot ??= 's1:' + sha256Hex(body).slice(3))
  };
}
