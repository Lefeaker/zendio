const ABSOLUTE_SCHEME = /^[a-z][a-z\d+.-]*:/iu;
const HTTP_URL = /^https?:\/\//iu;

/** Prefer the live document's base element, with a page URL for detached inputs. */
export function messageLinkBase(root: Node, sourceUrl: string): string {
  return HTTP_URL.test(root.baseURI) ? root.baseURI : sourceUrl;
}

export function resolveMessageLink(href: string, base: string): string {
  const relative = href.trim();
  if (!relative || relative.startsWith('#') || ABSOLUTE_SCHEME.test(relative)) return href;
  if (!HTTP_URL.test(base)) return href;
  try {
    const url = new URL(relative, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : href;
  } catch {
    return href;
  }
}

export function messageLinkDestinations(
  root: ParentNode,
  base: string,
  include: (link: Element) => boolean = () => true
): string[] {
  return Array.from(root.querySelectorAll('a[href]'))
    .filter(
      (link) => !link.closest('pre, code, source-footnote, .katex, .math-inline') && include(link)
    )
    .map((link) => resolveMessageLink(link.getAttribute('href') ?? '', base));
}
