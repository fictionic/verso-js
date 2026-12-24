import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Serve } from '@verso-js/contract';
import { toNodeRequestHandler } from '../util';
import { listen } from './util/listen';

afterEach(() => {
  vi.restoreAllMocks();
});

async function serveAndFetch(serve: Serve, init?: RequestInit): Promise<Response> {
  const handler = toNodeRequestHandler(serve);
  const { url, handled } = await listen(async (req, res) => {
    await handler(req, res);
  });
  const fetched = await fetch(new URL('/path?q=1', url), init);
  await handled;
  return fetched;
}

describe('toNodeRequestHandler', () => {
  test('the client gets the response of serve', async () => {
    const res = await serveAndFetch(
      async (req) => new Response(`${req.method} ${new URL(req.url).pathname} ${await req.text()}`, { status: 201 }),
      { method: 'POST', body: 'a=1' },
    );
    expect(res.status).toBe(201);
    expect(await res.text()).toBe('POST /path a=1');
  });

  test('serve gets the socket address as the ip', async () => {
    const res = await serveAndFetch((_req, info) => Promise.resolve(new Response(String(info.ip))));
    expect(await res.text()).toBe('127.0.0.1');
  });

  test('a serve that throws gives a 500, and is logged', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await serveAndFetch(async () => {
      throw new Error('serve boom');
    });
    expect(res.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledWith('Unexpected error', expect.objectContaining({ message: 'serve boom' }));
  });
});
