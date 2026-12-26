import {describe, test, expect, vi} from 'vitest';
import type {RequestInfo, Serve} from '@verso-js/contract';
import {compose, type Composable, type ComposableCtx} from '../core/server/composable';

const INFO: RequestInfo = {ip: '10.0.0.1'};

function req(path = '/'): Request {
  return new Request(`http://localhost${path}`);
}

function okFinal() {
  return vi.fn<Serve>(() => Promise.resolve(new Response('final')));
}

// records the ctx of each call, then calls next()
function recorder() {
  const seen: ComposableCtx[] = [];
  const composable: Composable = (ctx, next) => {
    seen.push(ctx);
    return next();
  };
  return {composable, seen};
}

describe('compose', () => {
  test('with no composables, the final handler gets the request and info', async () => {
    const final = okFinal();
    const request = req();

    const res = await compose([], final)(request, INFO);

    expect(await res.text()).toBe('final');
    expect(final).toHaveBeenCalledWith(request, INFO);
  });

  test('runs composables in order, and unwinds in reverse order', async () => {
    const calls: string[] = [];
    const step = (name: string): Composable => async (_ctx, next) => {
      calls.push(`${name} in`);
      const res = await next();
      calls.push(`${name} out`);
      return res;
    };
    const final: Serve = () => {
      calls.push('final');
      return Promise.resolve(new Response());
    };

    await compose([step('a'), step('b')], final)(req(), INFO);

    expect(calls).toEqual(['a in', 'b in', 'final', 'b out', 'a out']);
  });

  test('a composable that returns without calling next() skips the rest of the chain', async () => {
    const short: Composable = () => new Response('short');
    const later = vi.fn<Composable>();
    const final = okFinal();

    const res = await compose([short, later], final)(req(), INFO);

    expect(await res.text()).toBe('short');
    expect(later).not.toHaveBeenCalled();
    expect(final).not.toHaveBeenCalled();
  });
});

describe('ctx', () => {
  test('has the request, its url, and the ip', async () => {
    const rec = recorder();
    const request = req('/a?b=1');

    await compose([rec.composable], okFinal())(request, INFO);

    expect(rec.seen[0]!.request).toBe(request);
    expect(rec.seen[0]!.url.href).toBe('http://localhost/a?b=1');
    expect(rec.seen[0]!.ip).toBe('10.0.0.1');
  });

  test('is frozen', async () => {
    const rec = recorder();

    await compose([rec.composable], okFinal())(req(), INFO);

    expect(Object.isFrozen(rec.seen[0])).toBe(true);
  });
});

describe('next()', () => {
  test('with no overrides, passes the same request and ip downstream', async () => {
    const pass: Composable = (_ctx, next) => next();
    const rec = recorder();
    const request = req();

    await compose([pass, rec.composable], okFinal())(request, INFO);

    expect(rec.seen[0]!.request).toBe(request);
    expect(rec.seen[0]!.ip).toBe('10.0.0.1');
  });

  test('a request override replaces the request downstream, and url follows it', async () => {
    const newRequest = req('/new');
    const rewrite: Composable = (_ctx, next) => next({request: newRequest});
    const rec = recorder();

    await compose([rewrite, rec.composable], okFinal())(req('/old'), INFO);

    expect(rec.seen[0]!.request.url).toBe(newRequest.url);
    expect(rec.seen[0]!.url.pathname).toBe('/new');
    expect(rec.seen[0]!.ip).toBe('10.0.0.1');
  });

  test('an ip override replaces the ip downstream', async () => {
    const setIp: Composable = (_ctx, next) => next({ip: '192.168.0.1'});
    const rec = recorder();

    await compose([setIp, rec.composable], okFinal())(req(), INFO);

    expect(rec.seen[0]!.ip).toBe('192.168.0.1');
  });

  test('an ip override of null sets the ip to null downstream', async () => {
    const clearIp: Composable = (_ctx, next) => next({ip: null});
    const rec = recorder();

    await compose([clearIp, rec.composable], okFinal())(req(), INFO);

    expect(rec.seen[0]!.ip).toBeNull();
  });

  test('the final handler gets the overrides', async () => {
    const newRequest = req('/new');
    const override: Composable = (_ctx, next) => next({request: newRequest, ip: '192.168.0.1'});
    const final = okFinal();

    await compose([override], final)(req(), INFO);

    const [finalRequest, finalInfo] = final.mock.calls[0]!;
    expect(finalRequest.url).toBe(newRequest.url);
    expect(finalInfo).toEqual({ip: '192.168.0.1'});
  });

  test('a request override keeps the upstream signal', async () => {
    const upstream = new AbortController();
    const rewrite: Composable = (_ctx, next) => next({request: req('/new')});
    const rec = recorder();

    await compose([rewrite, rec.composable], okFinal())(
      new Request('http://localhost/old', {signal: upstream.signal}),
      INFO,
    );
    const downstreamSignal = rec.seen[0]!.request.signal;
    expect(downstreamSignal.aborted).toBe(false);

    upstream.abort('client gone');

    expect(downstreamSignal.aborted).toBe(true);
    expect(downstreamSignal.reason).toBe('client gone');
  });

  test('a request override keeps its own signal', async () => {
    const own = new AbortController();
    const rewrite: Composable = (_ctx, next) =>
      next({request: new Request('http://localhost/new', {signal: own.signal})});
    const rec = recorder();

    await compose([rewrite, rec.composable], okFinal())(req('/old'), INFO);
    const downstreamSignal = rec.seen[0]!.request.signal;

    own.abort('timeout');

    expect(downstreamSignal.aborted).toBe(true);
    expect(downstreamSignal.reason).toBe('timeout');
  });

  test('a request override keeps its method, headers, and body', async () => {
    const rewrite: Composable = (_ctx, next) => next({
      request: new Request('http://localhost/new', {
        method: 'POST',
        headers: {'x-test': 'yes'},
        body: 'payload',
      }),
    });
    const rec = recorder();

    await compose([rewrite, rec.composable], okFinal())(req('/old'), INFO);
    const downstreamRequest = rec.seen[0]!.request;

    expect(downstreamRequest.method).toBe('POST');
    expect(downstreamRequest.headers.get('x-test')).toBe('yes');
    expect(await downstreamRequest.text()).toBe('payload');
  });

  test('calling next() twice throws', async () => {
    const twice: Composable = async (_ctx, next) => {
      await next();
      return next();
    };

    await expect(compose([twice], okFinal())(req(), INFO))
      .rejects.toThrow('[verso] cannot call next() more than once');
  });

  test('the guard on next() is per request', async () => {
    const pass: Composable = (_ctx, next) => next();
    const final = okFinal();
    const serve = compose([pass], final);

    await serve(req(), INFO);
    await serve(req(), INFO);

    expect(final).toHaveBeenCalledTimes(2);
  });

  test('an error downstream rejects the upstream next()', async () => {
    let caught: unknown;
    const catcher: Composable = async (_ctx, next) => {
      try {
        return await next();
      } catch (err) {
        caught = err;
        return new Response(null, {status: 500});
      }
    };
    const failing: Composable = () => {
      throw new Error('boom');
    };

    const res = await compose([catcher, failing], okFinal())(req(), INFO);

    expect(res.status).toBe(500);
    expect((caught as Error).message).toBe('boom');
  });
});
