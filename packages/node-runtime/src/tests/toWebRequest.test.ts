import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { toWebRequest } from '../vendor/hattip/node-request';

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

type Listening = {
  url: string;
  // settles when the handler finishes, and rejects with its error
  handled: Promise<void>;
};

const servers: http.Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// starts a server for one request. the handler's expects fail the test through `handled`.
async function listen(handler: Handler): Promise<Listening> {
  const { promise: handled, resolve, reject } = Promise.withResolvers<void>();
  const server = http.createServer(async (req, res) => {
    try {
      await handler(req, res);
      resolve();
    } catch (err) {
      reject(err);
    } finally {
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, handled };
}

function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return once(signal, 'abort').then(() => {});
}

describe('toWebRequest abort signal', () => {
  test('reading a POST body does not abort the signal', async () => {
    const { url, handled } = await listen(async (req, res) => {
      const reqClosed = once(req, 'close');
      const webReq = toWebRequest(req, res);
      expect(await webReq.text()).toBe('a=1');
      // since node 16, req emits close when the request is complete
      await reqClosed;
      expect(webReq.signal.aborted).toBe(false);
    });
    await fetch(url, { method: 'POST', body: 'a=1' });
    await handled;
  });

  test('a response that ends does not abort the signal', async () => {
    const { url, handled } = await listen(async (req, res) => {
      const webReq = toWebRequest(req, res);
      const resClosed = once(res, 'close');
      res.end('ok');
      await resClosed;
      expect(webReq.signal.aborted).toBe(false);
    });
    expect(await (await fetch(url)).text()).toBe('ok');
    await handled;
  });

  test.each(['GET', 'POST'])('a %s client disconnect before the response ends aborts the signal', async (method) => {
    const { url, handled } = await listen(async (req, res) => {
      const webReq = toWebRequest(req, res);
      if (method === 'POST') await webReq.text();
      res.writeHead(200);
      res.write('partial');
      await untilAborted(webReq.signal);
      expect(webReq.signal.aborted).toBe(true);
    });
    const ac = new AbortController();
    const response = await fetch(url, {
      method,
      body: method === 'POST' ? 'a=1' : undefined,
      signal: ac.signal,
    });
    await response.body!.getReader().read();
    ac.abort();
    await handled;
  });
});
