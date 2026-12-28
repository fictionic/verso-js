import { describe, expect, vi, beforeEach, onTestFinished, type Mock } from 'vitest';
import type { Serve } from '@verso-js/contract';
import { Fetch, setFetchInterceptor } from '../core/common/fetch/Fetch';
import { nativeFetch } from '../core/common/fetch/nativeFetch';
import type { DehydratedCache } from '../core/common/fetch/cache';
import type { ServerSettings } from '../core/config';
import { ServerCookies } from '../core/server/ServerCookies';
import { initAbort } from '../core/common/abort';
import { testWithRLS } from '../userland/testing/rls';
import { serverSide, clientSide } from '../userland/testing/isomorphic';

// nativeFetch captures globalThis.fetch at import, so a global stub has no effect
vi.mock('../core/common/fetch/nativeFetch', () => ({ nativeFetch: vi.fn() }));

const mockFetch = vi.mocked(nativeFetch);

beforeEach(() => {
  mockFetch.mockReset();
});

function fullSettings(overrides?: Partial<ServerSettings>): ServerSettings {
  return {
    allowedHosts: ['localhost'],
    numTrustedProxies: 0,
    fetchOrigin: 'request-host',
    failsafeTtfbDeadlineMs: 20_000,
    failsafeResponseDeadlineMs: 20_000,
    ...overrides,
  };
}

function loopbackStub(): Mock<Serve> {
  return vi.fn<Serve>(async () => new Response('loopback'));
}

function initServer(opts: {
  request?: Request;
  settings?: Partial<ServerSettings>;
  loopback?: Serve;
  cookies?: boolean;
  ip?: string | null;
} = {}) {
  const request = opts.request ?? new Request('https://app.example.com/');
  const loopback = opts.loopback ?? loopbackStub();
  Fetch.serverInit(request, loopback, opts.ip ?? null, fullSettings(opts.settings));
  // init locks Fetch. unlock it, as the resolver does when the handler chain exists.
  Fetch.unlock();
  if (opts.cookies) new ServerCookies(request);
  return { request, loopback };
}

function initClient(fetchCache?: DehydratedCache) {
  Fetch.clientInit(fetchCache);
  Fetch.unlock();
}

function dehydrate(): DehydratedCache {
  return Fetch.getServerCache()!.dehydrate();
}

function nativeFetchRequest(call = 0): Request {
  return mockFetch.mock.calls[call]![0] as Request;
}

const jsonResponse = (body = '{"x":1}') =>
  new Response(body, { headers: { 'Content-Type': 'application/json' } });

// the URL parser reads each of these as a new host, not a path
const crossOriginSlashUrls = [
  '//other.example.com/api',
  '/\\other.example.com/api',
  '/\t/other.example.com/api',
];

// native fetch resolves these against the page URL. verso has no use for that,
// so it rejects them.
const pathRelativeUrls = ['api/data', './api/data', '../api/data', '?q=1'];

function describePathRelativeUrls(setup: () => void) {
  describe('Path-relative URLs', () => {
    testWithRLS.each(pathRelativeUrls)('%j is rejected; nativeFetch is not called', async (url) => {
      mockFetch.mockResolvedValue(new Response('ok', { headers: { 'Content-Type': 'text/plain' } }));
      setup();
      await expect(Fetch.fetch(url)).rejects.toThrow(url);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
}

const LOCK_ERROR = 'Cannot call fetch() during handler init';

function describeLock(init: () => void) {
  describe('Lock', () => {
    const url = 'https://api.example.com/data';

    testWithRLS('init locks fetch: it rejects, and nativeFetch is not called', async () => {
      init();
      await expect(Fetch.fetch(url)).rejects.toThrow(LOCK_ERROR);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    testWithRLS('unlock allows fetch', async () => {
      mockFetch.mockResolvedValue(jsonResponse());
      init();
      Fetch.unlock();
      await Fetch.fetch(url);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    testWithRLS('lock after unlock blocks fetch again', async () => {
      init();
      Fetch.unlock();
      Fetch.lock();
      await expect(Fetch.fetch(url)).rejects.toThrow(LOCK_ERROR);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
}

describe('Fetch orchestration', () => {
  serverSide(() => {
    describeLock(() => Fetch.serverInit(new Request('https://app.example.com/'), loopbackStub(), null, fullSettings()));

    describe('Server-side request orchestration', () => {
      testWithRLS('two concurrent GETs to the same URL hit nativeFetch once; both get the data', async () => {
        mockFetch.mockResolvedValue(jsonResponse('{"hello":"world"}'));
        initServer();
        const url = 'https://api.example.com/data';
        const [r1, r2] = await Promise.all([Fetch.fetch(url), Fetch.fetch(url)]);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(await r1.text()).toBe('{"hello":"world"}');
        expect(await r2.text()).toBe('{"hello":"world"}');
      });

      testWithRLS('POST bypasses the cache: each call hits nativeFetch', async () => {
        mockFetch.mockImplementation(async () => jsonResponse());
        initServer();
        const url = 'https://api.example.com/data';
        await Promise.all([
          Fetch.fetch(url, { method: 'POST' }),
          Fetch.fetch(url, { method: 'POST' }),
        ]);
        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      testWithRLS('POST with forceToCache is deduped/cached like a GET', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer();
        const url = 'https://api.example.com/data';
        await Promise.all([
          Fetch.fetch(url, { method: 'POST' }, { forceToCache: true }),
          Fetch.fetch(url, { method: 'POST' }, { forceToCache: true }),
        ]);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(dehydrate()['https://api.example.com/data']).toHaveLength(1);
      });

      testWithRLS('binary response without forceBinaryToCache: caller gets bytes, entry evicted from dehydrate', async () => {
        const bytes = new Uint8Array([1, 2, 3, 4, 5]);
        mockFetch.mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
        initServer();
        const url = 'https://api.example.com/img';
        const res = await Fetch.fetch(url);
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
        expect(dehydrate()[url]).toBeUndefined();
      });

      testWithRLS('binary response with forceBinaryToCache: present in dehydrate', async () => {
        mockFetch.mockResolvedValue(new Response(new Uint8Array([9, 8, 7]), { headers: { 'Content-Type': 'image/png' } }));
        initServer();
        const url = 'https://api.example.com/img';
        await Fetch.fetch(url, {}, { forceBinaryToCache: true });
        expect(dehydrate()[url]).toHaveLength(1);
      });

      testWithRLS('nativeFetch rejects: caller rejects and the error is captured in dehydrate', async () => {
        mockFetch.mockRejectedValue(new Error('network failure'));
        initServer();
        const url = 'https://api.example.com/data';
        await expect(Fetch.fetch(url)).rejects.toThrow('network failure');
        const entry = dehydrate()[url]![0]!;
        expect(entry.data.error).toEqual({ name: 'Error', message: 'network failure' });
        expect(entry.data.response).toBeNull();
      });

      testWithRLS('resolved GET is captured in dehydrate with the response data', async () => {
        mockFetch.mockResolvedValue(jsonResponse('{"a":1}'));
        initServer();
        const url = 'https://api.example.com/data';
        await Fetch.fetch(url);
        const entry = dehydrate()[url]![0]!;
        expect(entry.data.response).toEqual({ body: { text: '{"a":1}' }, status: 200 });
      });
    });

    describe('Origin / loopback resolution', () => {
      testWithRLS('relative URL with fetchOrigin "loopback" routes through the loopback Serve, not nativeFetch', async () => {
        const loopback = loopbackStub();
        initServer({ settings: { fetchOrigin: 'loopback' }, loopback, cookies: true });
        await Fetch.fetch('/api/data');
        expect(loopback).toHaveBeenCalledTimes(1);
        expect(mockFetch).not.toHaveBeenCalled();
      });

      testWithRLS('a loopback request gets the ip of the page request', async () => {
        const loopback = loopbackStub();
        initServer({ settings: { fetchOrigin: 'loopback' }, loopback, cookies: true, ip: '203.0.113.1' });
        await Fetch.fetch('/api/data');
        expect(loopback.mock.calls[0]![1]).toEqual({ ip: '203.0.113.1' });
      });

      testWithRLS('a loopback request has a null ip when the page request has a null ip', async () => {
        const loopback = loopbackStub();
        initServer({ settings: { fetchOrigin: 'loopback' }, loopback, cookies: true, ip: null });
        await Fetch.fetch('/api/data');
        expect(loopback.mock.calls[0]![1]).toEqual({ ip: null });
      });

      testWithRLS('without the loopback setting, a relative URL resolves against the request origin and hits nativeFetch', async () => {
        mockFetch.mockResolvedValue(new Response('ok', { headers: { 'Content-Type': 'text/plain' } }));
        const loopback = loopbackStub();
        initServer({ request: new Request('https://app.example.com/'), loopback, cookies: true });
        await Fetch.fetch('/api/data');
        expect(loopback).not.toHaveBeenCalled();
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(nativeFetchRequest().url).toBe('https://app.example.com/api/data');
      });

      testWithRLS.each(crossOriginSlashUrls)('a URL that starts with "/" but parses to another host (%j) does not use loopback', async (url) => {
        mockFetch.mockResolvedValue(jsonResponse());
        const loopback = loopbackStub();
        initServer({ settings: { fetchOrigin: 'loopback' }, loopback, cookies: true });
        await Fetch.fetch(url);
        expect(loopback).not.toHaveBeenCalled();
        expect(nativeFetchRequest().url).toBe('https://other.example.com/api');
      });
    });

    describePathRelativeUrls(() => initServer({ cookies: true }));

    describe('Abort signals', () => {
      const url = 'https://api.example.com/data';

      // the mock request settles only when its signal aborts
      function hangUntilAborted() {
        mockFetch.mockImplementation((input) => new Promise((_, reject) => {
          const { signal } = input as Request;
          signal.addEventListener('abort', () => reject(signal.reason));
        }));
      }

      testWithRLS('the caller signal aborts the request', async () => {
        initServer();
        initAbort(new AbortController().signal);
        hangUntilAborted();
        const caller = new AbortController();
        const res = Fetch.fetch(url, { signal: caller.signal });
        caller.abort();
        await expect(res).rejects.toMatchObject({ name: 'AbortError' });
      });

      testWithRLS('the verso signal aborts a request with no caller signal', async () => {
        initServer();
        const verso = new AbortController();
        initAbort(verso.signal);
        hangUntilAborted();
        const res = Fetch.fetch(url);
        verso.abort();
        await expect(res).rejects.toMatchObject({ name: 'AbortError' });
      });

      testWithRLS('the verso signal aborts a request with a caller signal', async () => {
        initServer();
        const verso = new AbortController();
        initAbort(verso.signal);
        hangUntilAborted();
        const res = Fetch.fetch(url, { signal: new AbortController().signal });
        verso.abort();
        await expect(res).rejects.toMatchObject({ name: 'AbortError' });
      });
    });

    describe('Interceptors', () => {
      testWithRLS('interceptor rewrites the URL: nativeFetch gets the rewritten URL, cache key stays the original', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer();
        setFetchInterceptor((url, init) => ({
          url: url === 'https://public.example.com/data' ? 'https://private.internal/data' : url,
          init,
        }));
        await Fetch.fetch('https://public.example.com/data');
        expect(nativeFetchRequest().url).toBe('https://private.internal/data');
        expect(Object.keys(dehydrate())).toEqual(['https://public.example.com/data']);
      });

      testWithRLS('interceptor injects headers: they appear on the Request passed to nativeFetch', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer();
        setFetchInterceptor((url) => ({ url, init: { headers: { 'X-Custom': 'yes' } } }));
        await Fetch.fetch('https://api.example.com/data');
        expect(nativeFetchRequest().headers.get('X-Custom')).toBe('yes');
      });

      testWithRLS('interceptor rewrites the body: nativeFetch gets the new body, cache key keeps the raw body', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer();
        setFetchInterceptor((url, init) => ({ url, init: { ...init, body: 'intercepted' } }));
        const url = 'https://api.example.com/data';
        await Fetch.fetch(url, { method: 'POST', body: 'raw' }, { forceToCache: true });
        expect(await nativeFetchRequest().text()).toBe('intercepted');
        expect(dehydrate()[url]![0]!.aux.body).toBe('raw');
      });

      testWithRLS('interceptor rewrites the method: nativeFetch gets the new method, cache key keeps the raw method', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer();
        setFetchInterceptor((url, init) => ({ url, init: { ...init, method: 'PUT' } }));
        const url = 'https://api.example.com/data';
        await Fetch.fetch(url, { method: 'POST' }, { forceToCache: true });
        expect(nativeFetchRequest().method).toBe('PUT');
        expect(dehydrate()[url]![0]!.aux.method).toBe('POST');
      });

      testWithRLS('no interceptor set: URL passes through unchanged (default identity)', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer();
        await Fetch.fetch('https://api.example.com/data');
        expect(nativeFetchRequest().url).toBe('https://api.example.com/data');
      });
    });

    describe('Cookie forwarding', () => {
      const withCookies = new Request('https://app.example.com/', {
        headers: { cookie: 'session=abc' },
      });

      testWithRLS('same-origin fetch auto-forwards the request cookies', async () => {
        mockFetch.mockResolvedValue(new Response('ok', { headers: { 'Content-Type': 'text/plain' } }));
        initServer({ request: withCookies, cookies: true });
        await Fetch.fetch('/api/data');
        expect(nativeFetchRequest().headers.get('Cookie')).toBe('session=abc');
      });

      testWithRLS('cross-origin does not forward by default', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: withCookies, cookies: true });
        await Fetch.fetch('https://other.example.com/api');
        expect(nativeFetchRequest().headers.get('Cookie')).toBeNull();
      });

      testWithRLS.each(crossOriginSlashUrls)('a URL that starts with "/" but parses to another host (%j) does not forward by default', async (url) => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: withCookies, cookies: true });
        await Fetch.fetch(url);
        expect(nativeFetchRequest().url).toBe('https://other.example.com/api');
        expect(nativeFetchRequest().headers.get('Cookie')).toBeNull();
      });

      testWithRLS('credentials "include" forces forwarding cross-origin', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: withCookies, cookies: true });
        await Fetch.fetch('https://other.example.com/api', { credentials: 'include' });
        expect(nativeFetchRequest().headers.get('Cookie')).toBe('session=abc');
      });

      testWithRLS('credentials "omit" prevents forwarding even same-origin', async () => {
        mockFetch.mockResolvedValue(new Response('ok', { headers: { 'Content-Type': 'text/plain' } }));
        initServer({ request: withCookies, cookies: true });
        await Fetch.fetch('/api/data', { credentials: 'omit' });
        expect(nativeFetchRequest().headers.get('Cookie')).toBeNull();
      });

      testWithRLS('forceForwardRequestCookies forces forwarding regardless of origin', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: withCookies, cookies: true });
        await Fetch.fetch('https://other.example.com/api', {}, { forceForwardRequestCookies: true });
        expect(nativeFetchRequest().headers.get('Cookie')).toBe('session=abc');
      });

      testWithRLS('forwardResponseSetCookieHeaders attaches the fetch response Set-Cookie to the page response', async () => {
        mockFetch.mockResolvedValue(
          new Response('ok', {
            headers: { 'Content-Type': 'text/plain', 'Set-Cookie': 'fromFetch=1; Path=/' },
          }),
        );
        initServer({ request: withCookies, cookies: true });
        await Fetch.fetch('/api/data', {}, { forwardResponseSetCookieHeaders: true });
        expect(ServerCookies.get()!.getResponseCookie('fromFetch')).toEqual({ kind: 'value', value: '1' });
      });
    });

    describe('Accept-Language and User-Agent forwarding', () => {
      const withBrowserHeaders = new Request('https://app.example.com/', {
        headers: { 'accept-language': 'fr-CA', 'user-agent': 'TestBrowser/1.0' },
      });

      testWithRLS.each(['/api/data', 'https://other.example.com/api'])('fetch to %j forwards both headers', async (url) => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: withBrowserHeaders, cookies: true });
        await Fetch.fetch(url);
        expect(nativeFetchRequest().headers.get('Accept-Language')).toBe('fr-CA');
        expect(nativeFetchRequest().headers.get('User-Agent')).toBe('TestBrowser/1.0');
      });

      testWithRLS('credentials "omit" still forwards both headers', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: withBrowserHeaders, cookies: true });
        await Fetch.fetch('/api/data', { credentials: 'omit' });
        expect(nativeFetchRequest().headers.get('Accept-Language')).toBe('fr-CA');
        expect(nativeFetchRequest().headers.get('User-Agent')).toBe('TestBrowser/1.0');
      });

      testWithRLS('a header that the caller sets is kept', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: withBrowserHeaders, cookies: true });
        await Fetch.fetch('/api/data', { headers: { 'Accept-Language': 'de' } });
        expect(nativeFetchRequest().headers.get('Accept-Language')).toBe('de');
        expect(nativeFetchRequest().headers.get('User-Agent')).toBe('TestBrowser/1.0');
      });

      testWithRLS('a header that the page request does not have is not forwarded', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ cookies: true });
        await Fetch.fetch('/api/data');
        expect(nativeFetchRequest().headers.get('Accept-Language')).toBeNull();
        expect(nativeFetchRequest().headers.get('User-Agent')).toBeNull();
      });

      testWithRLS('loopback request gets both headers', async () => {
        const loopback = loopbackStub();
        initServer({ request: withBrowserHeaders, cookies: true, loopback, settings: { fetchOrigin: 'loopback' } });
        await Fetch.fetch('/api/data');
        const loopbackRequest = loopback.mock.calls[0]![0];
        expect(loopbackRequest.headers.get('Accept-Language')).toBe('fr-CA');
        expect(loopbackRequest.headers.get('User-Agent')).toBe('TestBrowser/1.0');
      });
    });

    describe('Origin and Referer', () => {
      const pageRequest = new Request('https://app.example.com/page?q=1');

      testWithRLS('same-origin GET: no Origin; Referer is the full page URL', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: pageRequest, cookies: true });
        await Fetch.fetch('/api/data');
        expect(nativeFetchRequest().headers.get('Origin')).toBeNull();
        expect(nativeFetchRequest().headers.get('Referer')).toBe('https://app.example.com/page?q=1');
      });

      testWithRLS('same-origin POST: Origin is the page origin', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: pageRequest, cookies: true });
        await Fetch.fetch('/api/data', { method: 'POST' });
        expect(nativeFetchRequest().headers.get('Origin')).toBe('https://app.example.com');
        expect(nativeFetchRequest().headers.get('Referer')).toBe('https://app.example.com/page?q=1');
      });

      testWithRLS('cross-origin GET: Origin is the page origin; Referer is the page origin only', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: pageRequest, cookies: true });
        await Fetch.fetch('https://other.example.com/api');
        expect(nativeFetchRequest().headers.get('Origin')).toBe('https://app.example.com');
        expect(nativeFetchRequest().headers.get('Referer')).toBe('https://app.example.com/');
      });

      testWithRLS('HTTPS page to an http: URL: Origin is set; no Referer', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: pageRequest, cookies: true });
        await Fetch.fetch('http://other.example.com/api');
        expect(nativeFetchRequest().headers.get('Origin')).toBe('https://app.example.com');
        expect(nativeFetchRequest().headers.get('Referer')).toBeNull();
      });

      testWithRLS('caller-set Origin and Referer are replaced', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: pageRequest, cookies: true });
        await Fetch.fetch('https://other.example.com/api', {
          headers: { Origin: 'https://evil.example.com', Referer: 'https://evil.example.com/x' },
        });
        expect(nativeFetchRequest().headers.get('Origin')).toBe('https://app.example.com');
        expect(nativeFetchRequest().headers.get('Referer')).toBe('https://app.example.com/');
      });

      testWithRLS('caller-set Origin is removed on a same-origin GET', async () => {
        mockFetch.mockResolvedValue(jsonResponse());
        initServer({ request: pageRequest, cookies: true });
        await Fetch.fetch('/api/data', { headers: { Origin: 'https://evil.example.com' } });
        expect(nativeFetchRequest().headers.get('Origin')).toBeNull();
      });

      testWithRLS('loopback request gets both headers', async () => {
        const loopback = loopbackStub();
        initServer({ request: pageRequest, cookies: true, loopback, settings: { fetchOrigin: 'loopback' } });
        await Fetch.fetch('/api/data', { method: 'POST' });
        const loopbackRequest = loopback.mock.calls[0]![0];
        expect(loopbackRequest.headers.get('Origin')).toBe('https://app.example.com');
        expect(loopbackRequest.headers.get('Referer')).toBe('https://app.example.com/page?q=1');
      });
    });

    describe('Content-type-driven caching decision', () => {
      async function fetchAndCheckCached(contentType: string | null): Promise<boolean> {
        const url = 'https://api.example.com/resource';
        const headers: Record<string, string> = {};
        if (contentType) headers['Content-Type'] = contentType;
        // a string body would get an automatic text/plain Content-Type
        mockFetch.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { headers }));
        initServer();
        await Fetch.fetch(url);
        return dehydrate()[url] !== undefined;
      }

      testWithRLS.each(['text/html', 'application/json', 'text/plain'])(
        '%s is treated as text -> cached/present in dehydrate',
        async (ct) => {
          expect(await fetchAndCheckCached(ct)).toBe(true);
        },
      );

      testWithRLS.each(['image/png', 'application/octet-stream'])(
        '%s is treated as binary -> evicted/absent from dehydrate',
        async (ct) => {
          expect(await fetchAndCheckCached(ct)).toBe(false);
        },
      );

      testWithRLS('missing Content-Type is treated as binary -> absent from dehydrate', async () => {
        expect(await fetchAndCheckCached(null)).toBe(false);
      });

      testWithRLS('no body and no Content-Type is not binary -> cached with its status', async () => {
        const url = 'https://api.example.com/resource';
        mockFetch.mockResolvedValue(new Response(null, { status: 204 }));
        initServer();
        const res = await Fetch.fetch(url);
        expect(res.status).toBe(204);
        expect(dehydrate()[url]?.[0]?.data.response).toEqual({ body: null, status: 204 });
      });
    });
  });

  clientSide(() => {
    const URL = 'https://api.example.com/data';

    function dehydratedWith(requesters = 1): DehydratedCache {
      return {
        [URL]: [
          {
            aux: { method: 'GET', query: '', body: null },
            data: { response: { body: { text: '{"cached":true}' }, status: 200 }, error: null, requesters },
          },
        ],
      };
    }

    describeLock(() => Fetch.clientInit());

    describe('Client-side fetch branch', () => {
      testWithRLS('cache hit replays server data with no nativeFetch call, then consumes the entry', async () => {
        initClient(dehydratedWith(1));

        const hit = await Fetch.fetch(URL);
        expect(mockFetch).not.toHaveBeenCalled();
        expect(await hit.text()).toBe('{"cached":true}');

        mockFetch.mockResolvedValue(new Response('fresh', { headers: { 'Content-Type': 'text/plain' } }));
        await Fetch.fetch(URL);
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      testWithRLS('a pending entry evicted by a late arrival falls back to nativeFetch', async () => {
        mockFetch.mockResolvedValue(new Response('fresh', { headers: { 'Content-Type': 'application/octet-stream' } }));
        initClient({
          [URL]: [{
            aux: { method: 'GET', query: '', body: null },
            data: { response: null, error: null, requesters: 1 },
          }],
        });

        const pending = Fetch.fetch(URL);
        // the entry is still pending, so the fetch waits on the cache
        expect(mockFetch).not.toHaveBeenCalled();

        Fetch.getClientCache()!.receiveLateArrivalEviction({ url: URL, method: 'GET', body: null });

        const res = await pending;
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(await res.text()).toBe('fresh');
      });

      testWithRLS('a cached error is consumed: the next fetch goes to nativeFetch', async () => {
        initClient({
          [URL]: [{
            aux: { method: 'GET', query: '', body: null },
            data: { response: null, error: { name: 'Error', message: 'server boom' }, requesters: 1 },
          }],
        });

        await expect(Fetch.fetch(URL)).rejects.toThrow('server boom');
        expect(mockFetch).not.toHaveBeenCalled();

        mockFetch.mockResolvedValue(new Response('fresh', { headers: { 'Content-Type': 'text/plain' } }));
        const res = await Fetch.fetch(URL);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(await res.text()).toBe('fresh');
      });

      testWithRLS('URL absent from the rehydrated cache falls through to nativeFetch', async () => {
        mockFetch.mockResolvedValue(new Response('miss', { headers: { 'Content-Type': 'text/plain' } }));
        initClient(dehydratedWith(1));
        await Fetch.fetch('https://api.example.com/other');
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      testWithRLS('an entry with 2 requesters replays twice; the third fetch goes to nativeFetch', async () => {
        initClient(dehydratedWith(2));

        // in sequence, so the first fetch consumes the entry before the second
        const r1 = await Fetch.fetch(URL);
        const r2 = await Fetch.fetch(URL);
        expect(mockFetch).not.toHaveBeenCalled();
        expect(await r1.text()).toBe('{"cached":true}');
        expect(await r2.text()).toBe('{"cached":true}');

        mockFetch.mockResolvedValue(new Response('fresh', { headers: { 'Content-Type': 'text/plain' } }));
        const r3 = await Fetch.fetch(URL);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(await r3.text()).toBe('fresh');
      });

      testWithRLS('a root-relative URL that misses resolves against location.origin', async () => {
        mockFetch.mockResolvedValue(new Response('miss', { headers: { 'Content-Type': 'text/plain' } }));
        initClient();
        await Fetch.fetch('/api/data?x=1');
        expect(nativeFetchRequest().url).toBe(`${location.origin}/api/data?x=1`);
      });

      testWithRLS('a root-relative URL hits the cache under its raw URL', async () => {
        initClient({
          '/api/data': [{
            aux: { method: 'GET', query: '', body: null },
            data: { response: { body: { text: 'cached' }, status: 200 }, error: null, requesters: 1 },
          }],
        });
        const res = await Fetch.fetch('/api/data');
        expect(mockFetch).not.toHaveBeenCalled();
        expect(await res.text()).toBe('cached');
      });

      testWithRLS('post-hydration (clientInit with no payload) goes straight to nativeFetch', async () => {
        mockFetch.mockResolvedValue(new Response('live', { headers: { 'Content-Type': 'text/plain' } }));
        initClient();
        await Fetch.fetch(URL);
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });
    });

    describe('Cached errors before the client fetch', () => {
      function trackUnhandledRejections(): unknown[] {
        const reasons: unknown[] = [];
        const listener = (reason: unknown) => { reasons.push(reason); };
        process.on('unhandledRejection', listener);
        onTestFinished(() => { process.off('unhandledRejection', listener); });
        return reasons;
      }

      // the client fetch runs in a later task than clientInit (e.g. after the
      // route handler's dynamic import)
      const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

      testWithRLS('a rehydrated error is not reported as unhandled before the client fetch', async () => {
        const unhandled = trackUnhandledRejections();
        initClient({
          [URL]: [{
            aux: { method: 'GET', query: '', body: null },
            data: { response: null, error: { name: 'Error', message: 'server boom' }, requesters: 1 },
          }],
        });
        await nextTask();
        await expect(Fetch.fetch(URL)).rejects.toThrow('server boom');
        expect(unhandled).toEqual([]);
      });

      testWithRLS('a late-arrival error is not reported as unhandled before the client fetch', async () => {
        const unhandled = trackUnhandledRejections();
        initClient({
          [URL]: [{
            aux: { method: 'GET', query: '', body: null },
            data: { response: null, error: null, requesters: 1 },
          }],
        });
        Fetch.getClientCache()!.receiveLateArrivalData(
          { url: URL, method: 'GET', body: null },
          { response: null, error: { name: 'Error', message: 'late boom' }, requesters: 1 },
        );
        await nextTask();
        await expect(Fetch.fetch(URL)).rejects.toThrow('late boom');
        expect(unhandled).toEqual([]);
      });
    });

    describePathRelativeUrls(() => initClient());
  });
});
