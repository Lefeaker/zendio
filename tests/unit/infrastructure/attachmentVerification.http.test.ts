import { createServer, type Server } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createFetchRestClient } from '../../../src/infrastructure/restClient';

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback address');
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
}

describe('bounded native REST attachment readback', () => {
  it.each(['exact', 'changed', 'short', 'extra', 'missing'])(
    'checks raw bytes and the normalized authenticated path: %s',
    async (state) => {
      const seen: { method?: string; path?: string; auth?: string }[] = [];
      const server = createServer((request, response) => {
        seen.push({
          method: request.method,
          path: request.url,
          auth: request.headers.authorization
        });
        response.writeHead(state === 'missing' ? 404 : 200, {
          'Content-Type': 'application/octet-stream'
        });
        response.write(Buffer.from([0, 255]));
        response.end(
          Buffer.from(
            state === 'exact'
              ? [128]
              : state === 'short'
                ? []
                : state === 'extra'
                  ? [128, 7]
                  : [127]
          )
        );
      });
      const baseUrl = await listen(server);
      try {
        const matched = await createFetchRestClient().matchesFile(
          { baseUrl, vault: 'Vault', apiKey: 'synthetic' },
          'Vault/assets/a #.bin',
          new Blob([new Uint8Array([0, 255, 128])]),
          { deadlineAt: Date.now() + 1000 }
        );
        expect(matched).toBe(state === 'exact');
        expect(seen).toEqual([
          { method: 'GET', path: '/vault/assets/a%20%23.bin', auth: 'Bearer synthetic' }
        ]);
      } finally {
        await close(server);
      }
    }
  );

  it.each(['deadline', 'cancel'])('closes a stalled successful response on %s', async (mode) => {
    let received = () => {};
    const ready = new Promise<void>((resolve) => {
      received = resolve;
    });
    let disconnected = () => {};
    const closed = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    const server = createServer((_request, response) => {
      response.on('close', disconnected);
      response.writeHead(200);
      response.write('abc');
      received();
    });
    const baseUrl = await listen(server);
    const controller = new AbortController();
    try {
      const result = createFetchRestClient().matchesFile(
        { baseUrl, vault: 'Vault', apiKey: 'synthetic' },
        'a.bin',
        new Blob(['abc']),
        { deadlineAt: Date.now() + 500, signal: controller.signal }
      );
      const assertion = expect(result).rejects.toMatchObject({
        name: 'RequestInterruptedError',
        timedOut: mode === 'deadline'
      });
      await ready;
      if (mode === 'cancel') controller.abort();
      await assertion;
      await closed;
    } finally {
      await close(server);
    }
  });
});
