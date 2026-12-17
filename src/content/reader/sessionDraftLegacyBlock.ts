import { sha256Hex } from '@shared/sessionDrafts/pageIdentity';
// A section can contain several independent records with bold labels.
// Compare the preceding block even when the sentence itself is unique.
export function blockContext(
  segments: { node: Text; start: number; end: number }[],
  body: string,
  offset: number,
  section: { start: number },
  previous?: string
): { hash: string; window?: { from: number; end: number } } {
  const index = segments.findIndex((s) => s.end > offset);
  const block = segments[index]?.node.parentElement?.closest('p,li,td,th,blockquote,div');
  let start = offset;
  for (let i = index; i >= 0 && block?.contains(segments[i].node); i--) start = segments[i].start;
  const from = Math.max(section.start, start - 80);
  const preceding = body.slice(from, start).trim();
  const label = segments[index - 1]?.node.parentElement?.closest('strong,b');
  // Only the two-element form actually hashed the complete preceding
  // window. The record form can start at a shared caption after the subject.
  const legacy = () => ({
    hash: sha256Hex(JSON.stringify([preceding, label?.textContent?.trim() ?? ''])),
    window: { from, end: start }
  });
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
      if (previous && segment.end - key.length >= from) {
        const old = legacy();
        if (old.hash === previous) return old;
      }
      return {
        hash: sha256Hex(
          JSON.stringify([
            'record',
            key,
            body.slice(Math.max(segment.end, start - 80), start).trim()
          ])
        )
      };
    }
  }
  return legacy();
}

export function verifiesLegacySubject(
  owner: { start: number; label: string; labelEnd: number },
  body: string,
  offset: number,
  savedBlock: string,
  window: { from: number; end: number } | undefined,
  matchesContext: () => boolean
): boolean {
  const within = body.slice(Math.max(owner.labelEnd, offset - 80), offset).trim();
  if (sha256Hex(JSON.stringify(['record', owner.label, within])) === savedBlock) return true;
  const covered = window && window.from <= owner.start && owner.labelEnd <= window.end;
  return Boolean((covered || offset - owner.start <= 48) && matchesContext());
}
