export function longArticle(title: string, paragraphs = 400) {
  return `<!doctype html><html><head><title>${title}</title><style>
    body { margin: 24px; width: 740px; font: 16px/1.5 sans-serif; }
    .selection { display: inline-block; white-space: nowrap; }
    </style></head><body><article><h1>${title}</h1>${Array.from(
      { length: paragraphs },
      (_, index) =>
        `<p><span class="selection" id="selection-${index}">Evidence paragraph ${index} measured content.</span><br>${'Long article source evidence with a stable reproducible workload. '.repeat(5)}</p>`
    ).join('')}</article></body></html>`;
}
