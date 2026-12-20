// Exact slices only. The source text is already in this draft, and readers
// never need the page or a previous revision to reconstruct the value.
export type Fragment = string | [number, number];
const block = 128;
function prefix(text: string, index: number) {
  return (text.charCodeAt(index) << 16) | text.charCodeAt(index + 1);
}

export function textRangeEncoder(text: string) {
  const positions = new Map<string, number>();
  const prefixes = new Set<number>();
  for (let i = 0; i + block <= text.length; i += block) {
    const chunk = text.slice(i, i + block);
    if (positions.has(chunk)) continue;
    positions.set(chunk, i);
    prefixes.add(prefix(text, i));
  }
  return (base: string) => {
    const result: Fragment[] = [];
    let start = 0;
    for (let i = 0; i + block <= base.length; ) {
      // Skip impossible matches without allocating and hashing a full block.
      const at = prefixes.has(prefix(base, i))
        ? positions.get(base.slice(i, i + block))
        : undefined;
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
