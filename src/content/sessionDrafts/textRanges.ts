// Exact slices only. The source text is already in this draft, and readers
// never need the page or a previous revision to reconstruct the value.
export type Fragment = string | [number, number];
const block = 128;
const radix = 31;
let outgoingWeight = 1;
for (let i = 0; i < block; i++) outgoingWeight = Math.imul(outgoingWeight, radix);

function blockHash(text: string, index: number) {
  let hash = 0;
  for (let i = index; i < index + block; i++)
    hash = (Math.imul(hash, radix) + text.charCodeAt(i)) | 0;
  return hash;
}

export function textRangeEncoder(text: string) {
  const positions = new Map<string, number>();
  const hashes = new Set<number>();
  for (let i = 0; i + block <= text.length; i += block) {
    const chunk = text.slice(i, i + block);
    if (positions.has(chunk)) continue;
    positions.set(chunk, i);
    hashes.add(blockHash(text, i));
  }
  return (base: string) => {
    if (!hashes.size) return base ? [base] : [];
    const result: Fragment[] = [];
    let start = 0;
    let hash = 0;
    for (let i = 0; i + block <= base.length; ) {
      // Slide one UTF-16 unit on a miss, restart after skipping a matched run.
      // Hashes only filter candidates. The exact string still decides the offset.
      hash =
        i === start
          ? blockHash(base, i)
          : (Math.imul(hash, radix) +
              base.charCodeAt(i + block - 1) -
              Math.imul(base.charCodeAt(i - 1), outgoingWeight)) |
            0;
      const at = hashes.has(hash) ? positions.get(base.slice(i, i + block)) : undefined;
      if (at === undefined) {
        i++;
        continue;
      }
      if (i > start) result.push(base.slice(start, i));
      let length = block;
      // Extend long runs by whole blocks, then keep the exact final code units.
      while (
        i + length + block <= base.length &&
        text.startsWith(base.slice(i + length, i + length + block), at + length)
      )
        length += block;
      while (i + length < base.length && text[at + length] === base[i + length]) length++;
      result.push([at, length]);
      i += length;
      start = i;
    }
    if (start < base.length) result.push(base.slice(start));
    return result;
  };
}

export function expandTextRanges(parts: Fragment[], text: string, limit: number) {
  let length = 0;
  const decoded: string[] = [];
  for (const part of parts) {
    if (typeof part === 'string') {
      length += part.length;
      if (length > limit) break;
      decoded.push(part);
    } else if (Array.isArray(part) && part.length === 2) {
      const [at, size] = part;
      if (
        typeof at !== 'number' ||
        typeof size !== 'number' ||
        !Number.isSafeInteger(at) ||
        !Number.isSafeInteger(size) ||
        at < 0 ||
        size < block ||
        at + size > text.length
      )
        break;
      length += size;
      if (length > limit) break;
      decoded.push(text.slice(at, at + size));
    } else break;
  }
  return parts.length && decoded.length === parts.length ? decoded.join('') : undefined;
}
