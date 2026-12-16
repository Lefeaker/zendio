import type { bindNotebookClipboard } from './notebookClipboard';
import { createFrame, type NotebookVideoCaptures } from './notebookVideoCaptures';
import { codeLines } from './notebookSyntax';
import { selectionMap } from './notebookSelection';
import type { NotebookSpan } from './notebookTimestampDeletion';

interface RenderOptions {
  media: ReturnType<typeof bindNotebookClipboard>;
  video: NotebookVideoCaptures | undefined;
  remove(range: NotebookSpan): void;
  timestamp(link: HTMLAnchorElement, range: NotebookSpan, repeat: boolean): void;
}

const inline =
  /!?\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))+\)|\x60[^\x60]+\x60|\*\*[^*]+\*\*|__[^_]+__|==[^=]+==|~~[^~]+~~|\*[^*]+\*|\[\^\d+\]/gu;
const styles = {
  '**': 'strong',
  __: 'strong',
  '==': 'mark',
  '~~': 'del',
  '*': 'em',
  '\x60': 'code'
} as const;

export function renderNotebook(editor: HTMLElement, markdown: string, options: RenderOptions) {
  const doc = editor.ownerDocument;
  const map = selectionMap(editor);
  const fragment = doc.createDocumentFragment();
  const captures = options.video?.readCaptures() ?? [];
  const frameMap = new Map(
    captures.map((capture) => [
      encodeURIComponent(capture.id).replaceAll('(', '%28').replaceAll(')', '%29'),
      capture
    ])
  );
  // Each generated timestamp has its own frame slot, even without a screenshot.
  // Multiple entries can have the same URL, so bind the link when its slot arrives.
  const pendingTimestamps: { element: HTMLAnchorElement; end: number }[] = [];
  function text(parent: HTMLElement, value: string, start: number) {
    const node = doc.createTextNode(value);
    map.add(node, start, start + value.length);
    parent.append(node);
  }

  function item(raw: string, range: NotebookSpan) {
    const link = /^(!?)\[([^\]]*)\]\((.*)\)$/u.exec(raw);
    if (!link) {
      if (raw.startsWith('[^')) {
        const ref = doc.createElement('sup');
        ref.textContent = raw.slice(2, -1);
        return ref;
      }
      const delimiter = (
        (raw.startsWith('*') && !raw.startsWith('**')) || raw.startsWith('\x60')
          ? raw.slice(0, 1)
          : raw.slice(0, 2)
      ) as keyof typeof styles;
      const span = doc.createElement(styles[delimiter]);
      span.textContent = raw.slice(delimiter.length, -delimiter.length);
      return span;
    }
    const label = link[2] ?? '';
    const url = link[3] ?? '';
    if (link[1]) {
      const frame = frameMap.get(url.slice('zendio-frame:'.length));
      if (url.startsWith('zendio-frame:') && frame && options.video) {
        const matching = pendingTimestamps.filter(
          ({ element }) => element.getAttribute('href') === frame.url
        );
        const timestamp =
          matching.length === 1
            ? matching[0]
            : matching.find(
                ({ end }) => markdown.slice(end, range.from).trim() === frame.comment.trim()
              );
        if (timestamp && !frame.notebookTimestampHidden)
          timestamp.element.dataset.notebookCaptureId = frame.id;
        pendingTimestamps.length = 0;
        return createFrame(doc, frame, options.video, options.media.frame);
      }
      const id = /^aiob-attachment:(ai-image-[a-f0-9]{64})$/u.exec(url)?.[1];
      if (!id) return null;
      const img = doc.createElement('img');
      img.className = 'session-notebook-image';
      img.alt = label;
      img.tabIndex = 0;
      img.draggable = false;
      img.onclick = () => img.focus();
      img.onkeydown = (event) => {
        if (event.repeat || event.isComposing || !['Delete', 'Backspace'].includes(event.key))
          return;
        event.preventDefault();
        event.stopPropagation();
        options.remove(map.rangeOf(img) ?? range);
      };
      options.media.preview(img, id);
      return img;
    }
    if (!/^https?:\/\//iu.test(url)) return null;
    const anchor = doc.createElement('a');
    anchor.href = url;
    anchor.rel = 'noopener noreferrer';
    anchor.target = '_blank';
    anchor.textContent = label || '↗';
    anchor.title = url;
    anchor.draggable = false;
    if (/^(?:\d+:)?\d+:\d{2}$/u.test(label)) {
      anchor.className = 'session-notebook-link';

      anchor.onclick = (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        anchor.focus();
        const id = anchor.dataset.notebookCaptureId;
        if (id) options.video?.focusTimestamp(id);
      };
      anchor.onkeydown = (event) => {
        if (event.isComposing || !['Delete', 'Backspace'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        options.timestamp(anchor, map.rangeOf(anchor) ?? range, event.repeat);
      };
    }
    return anchor;
  }

  let start = 0;
  const lines = markdown.split('\n');
  const fenced = codeLines(lines);
  let continuation = false;
  for (const [index, line] of lines.entries()) {
    const code = fenced.has(index);
    const marker = !code
      ? (/^(#{1,6} |(?:[-+*]|\d+\.) |>\s?|\[\^\d+\]: |\t(?=!\[Screenshot\]\(zendio-frame:))/u.exec(
          line
        )?.[0] ?? '')
      : '';
    const block = doc.createElement(
      marker.startsWith('#')
        ? 'h' + (marker.length - 1)
        : marker.startsWith('>')
          ? 'blockquote'
          : 'div'
    );
    block.className = 'notebook-line';
    if (code) block.classList.add('notebook-code');
    const previous = fragment.lastElementChild;
    const ref = previous?.querySelector('mark ~ sup');
    const annotation = !options.video && ref && marker === '[^' + ref.textContent + ']: ';
    continuation = Boolean(annotation || (continuation && line.startsWith('    ')));
    if (continuation) {
      block.classList.add('notebook-annotation');
      if (annotation) {
        ref.setAttribute('hidden', '');
        if (previous?.hasAttribute('data-marker')) block.classList.add('is-indented');
      } else if (previous?.classList.contains('is-indented')) block.classList.add('is-indented');
    } else if (marker && !/^[#>\t]/u.test(marker)) {
      block.dataset.marker = marker.startsWith('[')
        ? marker.slice(2, -3) + '.'
        : /\d/u.test(marker)
          ? marker
          : '•';
    }
    const offset = start + (continuation && !marker ? 4 : marker.length);
    const value = line.slice(offset - start);
    let cursor = 0;
    if (!code)
      for (const match of value.matchAll(inline)) {
        const raw = match[0];
        const from = offset + match.index,
          to = from + raw.length;
        const element = item(raw, { from, to });
        if (!element) continue;
        if (
          element instanceof HTMLAnchorElement &&
          element.matches('.session-notebook-link') &&
          match.index === 0 &&
          /^\d+\. /u.test(marker)
        ) {
          pendingTimestamps.push({ element, end: to });
        }
        if (match.index > cursor) text(block, value.slice(cursor, match.index), offset + cursor);
        // Register the styled text only after the plain prefix. Caret lookup
        // walks the parts in document order, including during partial markup.
        if (element.matches('strong,em,mark,del,code') && element.firstChild) {
          const delimiter = (raw.length - (element.firstChild.textContent ?? '').length) / 2;
          map.add(element.firstChild, from + delimiter, to - delimiter);
        }
        const atomic = element.matches('img,a,sup,.session-notebook-frame');
        if (atomic) element.contentEditable = 'false';
        map.add(element, from, to, atomic);
        block.append(element);
        cursor = match.index + raw.length;
      }
    if (cursor < value.length) text(block, value.slice(cursor), offset + cursor);
    if (!block.hasChildNodes()) {
      const br = doc.createElement('br');
      block.append(br);
      map.add(br, offset, offset);
    }
    map.add(block, offset, start + line.length);
    fragment.append(block);
    start += line.length + 1;
  }
  map.add(editor, 0, markdown.length);
  editor.replaceChildren(fragment);
  return map;
}
