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
