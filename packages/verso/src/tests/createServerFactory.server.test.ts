import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ClientManifest, ServerRuntime } from '@verso-js/contract';
import { createServerFactory } from '../build/createServerFactory';
import { CLIENT_BUNDLE_URL_PREFIX } from '../build/paths';
import type { RoutableMethod } from '../core/config';
import { fillServerSettings } from '../core/config/server';
import type { ServerInterceptor } from '../core/server/interceptor';
import { defineEndpoint } from '../core/common/handler/Endpoint';
import { fetch } from '../core/common/fetch';

afterEach(() => {
  vi.restoreAllMocks();
});

const HOST = 'app.example.com';

const EMPTY_MANIFEST: ClientManifest = {
  global: { scripts: [], stylesheets: [] },
  routes: {},
};

const BUNDLES = new Set([
  'entry-abc.js',
  'assets/base-abc.css',
  'assets/logo-abc.svg',
  'assets/data-abc.unknownext',
]);

function runtimeWith(numTrustedProxies = 0): ServerRuntime {
  return {
    manifest: EMPTY_MANIFEST,
    loadBundle: async (basename) => BUNDLES.has(basename) ? new TextEncoder().encode(basename) : null,
    getEnv: (name) => ({ ALLOWED_HOSTS: HOST, NUM_TRUSTED_PROXIES: String(numTrustedProxies) })[name],
  };
}

const server = createServerFactory({
  routes: {},
  middleware: [],
  routeHandlers: {},
  settings: fillServerSettings(),
  resolvedInterceptors: [],
})(runtimeWith());

function getBundle(basename: string): Promise<Response> {
  return server.serve(new Request(`https://${HOST}${CLIENT_BUNDLE_URL_PREFIX}${basename}`), { ip: null });
}

describe('bundle serving', () => {
  test.each([
    ['entry-abc.js', 'text/javascript'],
    ['assets/base-abc.css', 'text/css'],
    ['assets/logo-abc.svg', 'image/svg+xml'],
    ['assets/data-abc.unknownext', 'application/octet-stream'],
  ])('%s is served as %s', async (basename, contentType) => {
    const res = await getBundle(basename);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(contentType);
    expect(await res.text()).toBe(basename);
  });

  test('a bundle that loadBundle does not find is a 404', async () => {
    const res = await getBundle('missing-abc.js');
    expect(res.status).toBe(404);
  });
});

describe('interceptors', () => {
  function serverWith(interceptors: ServerInterceptor[], numTrustedProxies = 0) {
    return createServerFactory({
      routes: {},
      middleware: [],
      routeHandlers: {},
      settings: fillServerSettings(),
      resolvedInterceptors: interceptors,
    })(runtimeWith(numTrustedProxies));
  }

  const bundleUrl = `https://${HOST}${CLIENT_BUNDLE_URL_PREFIX}entry-abc.js`;

  test('an interceptor sees the public url', async () => {
    const seen: string[] = [];
    const record: ServerInterceptor = (ctx, next) => {
      seen.push(ctx.url.href);
      return next();
    };
    const server = serverWith([record], 1);

    await server.serve(new Request('http://10.0.0.5:8080/x', {
      headers: { 'x-forwarded-host': HOST, 'x-forwarded-proto': 'https' },
    }), { ip: null });

    expect(seen).toEqual([`https://${HOST}/x`]);
  });

  test('an interceptor does not run for a host that is not allowed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const record = vi.fn<ServerInterceptor>((_ctx, next) => next());

    const res = await serverWith([record]).serve(new Request('https://evil.example.com/'), { ip: null });

    expect(res.status).toBe(421);
    expect(record).not.toHaveBeenCalled();
  });

  test('an interceptor does not run for a cross-site POST', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const record = vi.fn<ServerInterceptor>((_ctx, next) => next());

    const res = await serverWith([record]).serve(new Request(bundleUrl, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.com' },
    }), { ip: null });

    expect(res.status).toBe(403);
    expect(record).not.toHaveBeenCalled();
  });

  test('behind a trusted proxy, a POST from the public origin passes cross-origin protection', async () => {
    const record = vi.fn<ServerInterceptor>((_ctx, next) => next());
    const server = serverWith([record], 1);

    await server.serve(new Request('http://10.0.0.5:8080/x', {
      method: 'POST',
      headers: { 'x-forwarded-host': HOST, 'x-forwarded-proto': 'https', origin: `https://${HOST}` },
    }), { ip: null });

    expect(record).toHaveBeenCalled();
  });

  test('an interceptor gets the ip from the runtime', async () => {
    const seen: (string | null)[] = [];
    const record: ServerInterceptor = (ctx, next) => {
      seen.push(ctx.ip);
      return next();
    };

    await serverWith([record]).serve(new Request(bundleUrl), { ip: '203.0.113.1' });

    expect(seen).toEqual(['203.0.113.1']);
  });

  test('an interceptor gets the client ip from X-Forwarded-For behind a trusted proxy', async () => {
    const seen: (string | null)[] = [];
    const record: ServerInterceptor = (ctx, next) => {
      seen.push(ctx.ip);
      return next();
    };
    const server = serverWith([record], 1);

    await server.serve(new Request(bundleUrl, {
      headers: { 'x-forwarded-for': '198.51.100.7' },
    }), { ip: '10.0.0.5' });

    expect(seen).toEqual(['198.51.100.7']);
  });

  test('X-Forwarded-For with fewer entries than numTrustedProxies is a 500', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const record = vi.fn<ServerInterceptor>((_ctx, next) => next());
    const server = serverWith([record], 2);

    const res = await server.serve(new Request(bundleUrl, {
      headers: { 'x-forwarded-for': '198.51.100.7' },
    }), { ip: '10.0.0.5' });

    expect(res.status).toBe(500);
    expect(record).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
  });

  function loopbackServer(numTrustedProxies: number, interceptor: ServerInterceptor, innerMethod: RoutableMethod = 'GET') {
    return createServerFactory({
      routes: {
        Outer: { path: '/outer', handler: 'Outer' },
        Inner: { path: '/inner', handler: 'Inner', method: innerMethod },
      },
      middleware: [],
      routeHandlers: {
        Outer: defineEndpoint(() => {
          let inner: Promise<string>;
          return {
            getRouteDirective: () => {
              inner = fetch('/inner', { method: innerMethod }).then((res) => res.text());
              return { kind: 'ok' };
            },
            getContentType: () => 'text/plain',
            getResponseData: () => inner,
          };
        }),
        Inner: defineEndpoint(() => ({
          getRouteDirective: () => ({ kind: 'ok' }),
          getContentType: () => 'text/plain',
          getResponseData: () => 'inner',
        })),
      },
      settings: fillServerSettings({ fetchOrigin: 'loopback' }),
      resolvedInterceptors: [interceptor],
    })(runtimeWith(numTrustedProxies));
  }

  function pathAndIpRecorder() {
    const seen: [string, string | null][] = [];
    const record: ServerInterceptor = (ctx, next) => {
      seen.push([ctx.url.pathname, ctx.ip]);
      return next();
    };
    return { seen, record };
  }

  test('an interceptor gets the page request ip on a loopback fetch', async () => {
    const { seen, record } = pathAndIpRecorder();
    const server = loopbackServer(0, record);

    const res = await server.serve(new Request(`https://${HOST}/outer`), { ip: '203.0.113.1' });

    expect(await res.text()).toBe('inner');
    expect(seen).toEqual([
      ['/outer', '203.0.113.1'],
      ['/inner', '203.0.113.1'],
    ]);
  });

  test('behind a trusted proxy, a loopback fetch keeps the client ip from X-Forwarded-For', async () => {
    const { seen, record } = pathAndIpRecorder();
    const server = loopbackServer(1, record);

    const res = await server.serve(new Request(`https://${HOST}/outer`, {
      headers: { 'x-forwarded-for': '198.51.100.7' },
    }), { ip: '10.0.0.5' });

    expect(await res.text()).toBe('inner');
    expect(seen).toEqual([
      ['/outer', '198.51.100.7'],
      ['/inner', '198.51.100.7'],
    ]);
  });

  test('a loopback POST passes cross-origin protection', async () => {
    const server = loopbackServer(0, (_ctx, next) => next(), 'POST');

    const res = await server.serve(new Request(`https://${HOST}/outer`), { ip: null });

    expect(await res.text()).toBe('inner');
  });

  test('an interceptor runs before bundle serving, and can respond in its place', async () => {
    const block: ServerInterceptor = () => new Response('blocked', { status: 403 });

    const res = await serverWith([block]).serve(new Request(bundleUrl), { ip: null });

    expect(res.status).toBe(403);
    expect(await res.text()).toBe('blocked');
  });

  test('an interceptor can change the response from downstream', async () => {
    const addHeader: ServerInterceptor = async (_ctx, next) => {
      const res = await next();
      const changed = new Response(res.body, res);
      changed.headers.set('x-intercepted', 'yes');
      return changed;
    };

    const res = await serverWith([addHeader]).serve(new Request(bundleUrl), { ip: null });

    expect(res.headers.get('x-intercepted')).toBe('yes');
    expect(await res.text()).toBe('entry-abc.js');
  });

  test('an error in an interceptor gives a 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fail: ServerInterceptor = () => {
      throw new Error('boom');
    };

    const res = await serverWith([fail]).serve(new Request(bundleUrl), { ip: null });

    expect(res.status).toBe(500);
  });
});

describe('route resolution errors', () => {
  test('an error in getRouteDirective gives a 500 and logs it as the cause', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const thrown = new Error('boom');
    const server = createServerFactory({
      routes: { Fail: { path: '/fail', handler: 'Fail' } },
      middleware: [],
      routeHandlers: {
        Fail: defineEndpoint(() => ({
          getRouteDirective: () => { throw thrown; },
          getContentType: () => 'text/plain',
          getResponseData: () => '',
        })),
      },
      settings: fillServerSettings(),
      resolvedInterceptors: [],
    })(runtimeWith());

    const res = await server.serve(new Request(`https://${HOST}/fail`), { ip: null });

    expect(res.status).toBe(500);
    expect(consoleError).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ cause: thrown }),
    );
  });
});
