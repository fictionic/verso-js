import { once } from 'node:events';
import { describe, expect, test } from 'vitest';
import { toWebRequest } from '../vendor/hattip/node-request';
import { listen } from './util/listen';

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
