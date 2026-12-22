import { describe, expect, test } from 'vitest';
import { sendWebResponse } from '../vendor/hattip/node-response';
import { listen } from './util/listen';

const CHUNK_SIZE = 256 * 1024; // larger than the socket high-water mark, so each write waits for drain
const CHUNK_COUNT = 20;

// each chunk comes after a setImmediate, so sendWebResponse streams it (no full buffering)
function slowLargeBody(): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    async pull(controller) {
      await new Promise((r) => setImmediate(r));
      if (sent === CHUNK_COUNT) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(CHUNK_SIZE));
      sent++;
    },
  });
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// sends `response` with sendWebResponse, and returns what fetch got
async function sendAndFetch(response: Response): Promise<Response> {
  const { url, handled } = await listen(async (req, res) => {
    await sendWebResponse(req, res, response);
  });
  const fetched = await fetch(url);
  await handled;
  return fetched;
}

describe('sendWebResponse', () => {
  test('sends the status and status text', async () => {
    const res = await sendAndFetch(new Response('x', { status: 418, statusText: "I'm a teapot" }));
    expect(res.status).toBe(418);
    expect(res.statusText).toBe("I'm a teapot");
  });

  test('sends each Set-Cookie as its own header', async () => {
    const headers = new Headers();
    headers.append('Set-Cookie', 'a=1');
    headers.append('Set-Cookie', 'b=2');
    const res = await sendAndFetch(new Response('x', { headers }));
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });

  test('a body that is all available at once gets a Content-Length', async () => {
    const res = await sendAndFetch(new Response('hello'));
    expect(res.headers.get('Content-Length')).toBe('5');
    expect(await res.text()).toBe('hello');
  });

  test('no body gets a Content-Length of 0', async () => {
    const res = await sendAndFetch(new Response(null));
    expect(res.headers.get('Content-Length')).toBe('0');
  });

  test('a streamed body arrives in chunks before the end', async () => {
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        pulls++;
        if (pulls === 1) {
          await new Promise((r) => setImmediate(r));
          controller.enqueue(encoder.encode('first'));
        } else {
          await released;
          controller.enqueue(encoder.encode('second'));
          controller.close();
        }
      },
    });
    const { url, handled } = await listen(async (req, res) => {
      await sendWebResponse(req, res, new Response(body));
    });
    const reader = (await fetch(url)).body!.getReader();
    // the server sends 'second' only after the client has read 'first'
    expect(decoder.decode((await reader.read()).value)).toBe('first');
    release();
    let rest = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      rest += decoder.decode(chunk.value);
    }
    expect(rest).toBe('second');
    await handled;
  });

  test('a client disconnect cancels the body', async () => {
    const { promise: cancelled, resolve: onCancel } = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await sleep(10);
        controller.enqueue(encoder.encode('tick'));
      },
      cancel() {
        onCancel();
      },
    });
    const { url, handled } = await listen(async (req, res) => {
      await sendWebResponse(req, res, new Response(body));
    });
    const ac = new AbortController();
    const res = await fetch(url, { signal: ac.signal });
    await res.body!.getReader().read();
    ac.abort();
    await cancelled;
    await handled;
  });
});

describe('sendWebResponse backpressure', () => {
  test('leaves no error listeners on the response after drain waits', async () => {
    const { url, handled } = await listen(async (req, res) => {
      const errorListenersBefore = res.listenerCount('error');
      await sendWebResponse(req, res, new Response(slowLargeBody()));
      expect(res.listenerCount('error')).toBe(errorListenersBefore);
    });
    const body = await (await fetch(url)).arrayBuffer();
    expect(body.byteLength).toBe(CHUNK_SIZE * CHUNK_COUNT);
    await handled;
  });
});
