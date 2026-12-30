// This packaged worker has no extension API dependencies. Its owner enforces
// the deadline by terminating the worker, even during native RegExp execution.
self.onmessage = ({ data: { url, patterns } }) => {
  const index = patterns.findIndex((pattern) => new RegExp(pattern, 'i').test(url));
  self.postMessage(index);
};
