import TurndownService from 'turndown';
import { applyObsidianRules } from '@third-party/obsidian-clipper/markdownRules';

export function createClipperTurndown(baseUrl: string): TurndownService {
  const turndown = new TurndownService({ codeBlockStyle: 'fenced', headingStyle: 'atx' });
  applyObsidianRules(turndown);

  turndown.addRule('sourceLink', {
    filter: (node) => node.nodeName === 'A' && node.hasAttribute('href'),
    replacement: (content, node) => {
      const element = node as Element;
      const href = element.getAttribute('href');
      if (!href) return content;
      try {
        const url = new URL(href, baseUrl);
        if (!['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol)) return content;
        const target = url.href.replace(/\(/g, '%28').replace(/\)/g, '%29');
        const title = element.getAttribute('title')?.replace(/\s+/g, ' ').replace(/"/g, '\\"');
        return '[' + content + '](' + target + (title ? ' "' + title + '"' : '') + ')';
      } catch {
        return content;
      }
    }
  });

  turndown.addRule('imageExternalOnly', {
    filter: 'img',
    replacement: (_content: string, node: Node) => {
      // Cast to Element to access getAttribute method
      const element = node as Element;
      const src = element.getAttribute('src');
      if (!src) {
        return '';
      }
      const absUrl = new URL(src, baseUrl).toString();
      const alt = (element.getAttribute('alt') || '').replace(/\|/g, '-');
      return `![${alt}](${absUrl})`;
    }
  });

  return turndown;
}
