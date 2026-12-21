import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

type Listening = {
  url: string;
  // settles when the handler finishes, and rejects with its error
  handled: Promise<void>;
};

// starts a server for one request. the handler's expects fail the test through `handled`.
// the server closes when the test finishes.
export async function listen(handler: Handler): Promise<Listening> {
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
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, handled };
}
