import type {RequestInfo, Serve} from '@verso-js/contract';
import type {FetchOrigin, ServerSettings} from '../../config';
import {getAbortSignal} from '../abort';
import {ServerCookies} from '../../server/ServerCookies';
import { getRLS } from '../RequestLocalStorage';
import { FetchClientCache, FetchServerCache, type CacheableRequest, type DehydratedCache } from './cache';
import { nativeFetch } from './nativeFetch';
import type { FetchRequestInterceptor, FetchRequestSettings, VersoFetchInit } from './types';
import {hasBinaryBody} from '../util/body';
import {exhaustive} from '../../../util/invariant';

const DEFAULT_SETTINGS: Required<FetchRequestSettings> = {
  forceToCache: false,
  forceBinaryToCache: false,
  forceForwardRequestCookies: false,
  forwardResponseSetCookieHeaders: false,
};

function fillSettings(primary: FetchRequestSettings | undefined, overrides: FetchRequestSettings | undefined): Required<FetchRequestSettings> {
  return Object.assign({}, DEFAULT_SETTINGS, primary, overrides);
}

// the browser sends these headers on every fetch(), to every origin.
// forward them from the page request, so that server-side responses are isomorphic.
const FORWARDED_REQUEST_HEADERS = ['Accept-Language', 'User-Agent'];

const RLS = getRLS<{
  clientCache?: FetchClientCache;
  serverCache?: FetchServerCache;
  forwardedRequestHeaders?: Headers;
  requestUrl?: string;
  requestOrigin?: string;
  loopbackInfo?: RequestInfo;
  originSetting?: FetchOrigin;
  handleLoopbackRequest?: Serve;
  interceptor?: FetchRequestInterceptor;
  locked?: boolean; // prevent calling fetch in handler init
}>();

// the verso-facing interface
export const Fetch = {
  serverInit,
  clientInit,
  lock,
  unlock,
  getServerCache,
  getClientCache,
  fetch,
};

export function setFetchInterceptor(interceptor: FetchRequestInterceptor) {
  RLS().interceptor = interceptor;
}

function serverInit(
  nativeRequest: Request,
  loopback: Serve,
  clientIp: string | null,
  serverSettings: ServerSettings,
) {
  lock();
  RLS().serverCache = new FetchServerCache();
  const forwardedRequestHeaders = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = nativeRequest.headers.get(name);
    if (value !== null) forwardedRequestHeaders.set(name, value);
  }
  RLS().forwardedRequestHeaders = forwardedRequestHeaders;
  RLS().requestUrl = nativeRequest.url;
  RLS().requestOrigin = new URL(nativeRequest.url).origin;
  RLS().originSetting = serverSettings.fetchOrigin;
  RLS().handleLoopbackRequest = loopback;
  // loopback requests don't really have an IP, because there isn't really a
  // socket. but for isomorphism we use the client's IP. only affects server
  // interceptors; e.g. IP-based rate-limiting.
  RLS().loopbackInfo = { ip: clientIp };
}

function clientInit(fetchCache?: DehydratedCache) {
  lock();
  const cache = new FetchClientCache();
  if (fetchCache) {
    cache.rehydrate(fetchCache);
  }
  RLS().clientCache = cache;
}

function lock() {
  RLS().locked = true;
}

function unlock() {
  RLS().locked = false;
}

function getServerCache() {
  return RLS().serverCache;
}

function getClientCache() {
  return RLS().clientCache;
}

/**
 * Isomorphic wrapper around native fetch.
 * Intentionally only supporting url inputs because it's not worth the
 * complexity when the main use-case is for relative urls, which cannot be
 * passed to URL or Request objects.
 */
async function fetch(rawUrl: string, rawInit: VersoFetchInit = {}, overrideSettings?: FetchRequestSettings): Promise<Response> {
  if (RLS().locked) {
    throw new Error('[verso] Cannot call fetch() during handler init');
  }
  const {
    url: interceptedUrl,
    init: _interceptedInit,
    settings: interceptedSettings,
  } = interceptRequest(rawUrl, rawInit);

  if (isPathRelativeUrl(interceptedUrl)) {
    throw new Error(`Refusing to fetch against path-relative url '${interceptedUrl}'`);
  }

  const interceptedInit: VersoFetchInit = _interceptedInit ?? {};

  const {
    forceToCache,
    forceBinaryToCache,
    forceForwardRequestCookies,
    forwardResponseSetCookieHeaders,
  } = fillSettings(interceptedSettings, overrideSettings);

  // TODO: strip out stuff from the request that isn't isomorphic or that we don't need? (see RSA)

  const { resolvedUrl, useLoopback } = resolveRelativeUrl(interceptedUrl);

  const resolvedInit = {
    ...interceptedInit,
    ...resolveForwardedHeaders(interceptedUrl, interceptedInit, forceForwardRequestCookies),
    ...resolveAbortSignal(interceptedInit),
  };

  const resolvedRequest = new Request(resolvedUrl, resolvedInit);

  const sendRequest = () => {
    if (useLoopback) {
      return RLS().handleLoopbackRequest!(resolvedRequest, RLS().loopbackInfo!);
    } else {
      return nativeFetch(resolvedRequest);
    }
  };

  const useCache = resolvedRequest.method === 'GET' || forceToCache;

  if (!useCache) {
    return sendRequest();
  }

  // the cache key must be derived only from the raw request. interceptors
  // should not be able to modify the cache key, as they might not be
  // isomorphic.
  const req: CacheableRequest = {
    url: rawUrl,
    method: rawInit?.method ?? 'GET',
    body: rawInit?.body ?? null,
  };

  if (globalThis.IS_SERVER) {
    const cache = getServerCache()!;
    const { hit, responsePromise } = cache.receiveRequest(req);
    if (!hit) {
      try {
        // make the request
        const res = await sendRequest();
        if (forwardResponseSetCookieHeaders) {
          // grab set-cookie headers and attach them to the page response
          const headers = res.headers.getSetCookie();
          ServerCookies.get()!.setResponseSetCookieHeaders(headers);
        }
        if (hasBinaryBody(res) && !forceBinaryToCache) {
          // evict from cache, reuse the response for any parallel requesters
          cache.receiveUnmarshallableResponse(req, res);
        } else {
          // cache the response for transport
          await cache.receiveResponse(req, res);
        }
      } catch (error: any) {
        cache.receiveError(req, error);
      };
    }
    // give the caller back the response from the cache. they don't get the real
    // response.
    // (technically evicted requests do send back the original response)
    return responsePromise;
  } else {
    // IS_CLIENT
    const cache = getClientCache()!;
    const received = cache.receiveRequest(req);
    switch (received.kind) {
      case 'hit':
        // wait for the response (data might be here already, or it might be a
        // late arrival), then consume it and replay it isomorphically
        return received.resultPromise
          .then((result) => {
            switch (result.kind) {
              case 'response':
                // got the response out of the cache! hand it up to the caller
                return result.response;
              case 'eviction':
                // the server can't actually send us the response. we have to
                // issue the request ourselves.
                return sendRequest();
              default:
                exhaustive(result);
            }
          })
          // if this rejects, it will reject with a reconstructed version of the
          // original error. just let that propagate to the caller.
          .finally(() => {
            // either way, ensure the cache knows we've handled the request
            cache.consumeResponse(req);
          });
      case 'miss':
        // either we're post-hydration, or the client made a non-isomorphic
        // request. either way, all we can do is pass through.
        return sendRequest();
      default:
        exhaustive(received);
    }
  }
}

const interceptRequest: FetchRequestInterceptor = (url, init) => {
  const interceptor = RLS().interceptor ?? defaultInterceptor;
  return interceptor(url, init);
}

const defaultInterceptor: FetchRequestInterceptor = (url, init) => {
  return { url, init };
}

// we're calling native fetch() with a Request object, so we have to resolve
// relative urls into absolute urls on server and on client.
function resolveRelativeUrl(interceptedUrl: string): { resolvedUrl: string, useLoopback?: boolean } {
  // requestOrigin is the origin specified by the Verso request's Host header
  const origin = globalThis.IS_SERVER ? RLS().requestOrigin : location.origin;
  // throw if url string is not a valid url (absolute or relative).
  // (note that we are not caching these errors, because they occur before we
  // can assemble the Request)
  // (the behavior should still be isomorphic, however)
  const resolvedUrl = new URL(interceptedUrl, origin).href;
  // determine if we should use loopback: server-side, relative url, only if setting is set
  const useLoopback = globalThis.IS_SERVER && isRootRelativeUrl(interceptedUrl) && RLS().originSetting === 'loopback';
  return {
    resolvedUrl,
    useLoopback,
  };
}

// path-relative URLs can't work in Verso because the base path can't be known
// until after resolution. if you need this, just use native fetch clientside.
function isPathRelativeUrl(urlString: string): boolean {
  const isAbsolute = URL.canParse(urlString, undefined); // can parse without a base origin
  const isRootRelativeOrProtocolRelative = urlString.startsWith('/');
  return !isAbsolute && !isRootRelativeOrProtocolRelative;
}

function resolveAbortSignal(interceptedInit: VersoFetchInit = {}): VersoFetchInit {
  const callerSignal = interceptedInit.signal;
  const versoSignal = getAbortSignal();
  return {
    signal: callerSignal ? AbortSignal.any([callerSignal, versoSignal]) : versoSignal,
  };
}

function resolveForwardedHeaders(interceptedUrl: string, interceptedInit: VersoFetchInit, forceForwardRequestCookies?: boolean): VersoFetchInit {
  // client-side, we let the browser handle setting the request headers.
  if (!globalThis.IS_SERVER) return {};
  // server-side, we try our best to mimic the browser's behavior, for isomorphism.
  const headers = new Headers(interceptedInit.headers);
  // first the Cookie header. have to be careful with this one bc security reasons!!
  if (shouldForwardCookies(interceptedUrl, interceptedInit, forceForwardRequestCookies)) {
    headers.set('Cookie', ServerCookies.get()!.getRequestCookieHeader());
  }
  // then there are some headers that we always forward
  RLS().forwardedRequestHeaders!.forEach((value, name) => {
    // like the browser, keep a value that the caller set
    if (!headers.has(name)) headers.set(name, value);
  });
  // finally Origin and Referer, which also have some security policies
  setProvenanceHeaders(headers, interceptedUrl, interceptedInit);
  return { headers };
}

function setProvenanceHeaders(headers: Headers, interceptedUrl: string, interceptedInit: VersoFetchInit) {
  const isSameOrigin = isSameOriginUrl(interceptedUrl);
  const method = (interceptedInit.method ?? 'GET').toUpperCase();
  if (!isSameOrigin || (method !== 'GET' && method !== 'HEAD')) {
    headers.set('Origin', RLS().requestOrigin!);
  } else {
    headers.delete('Origin');
  }
  const referrer = getReferrer(interceptedUrl, isSameOrigin);
  if (referrer !== null) {
    headers.set('Referer', referrer);
  } else {
    headers.delete('Referer');
  }
}

// the browser's default referrer policy: strict-origin-when-cross-origin
function getReferrer(interceptedUrl: string, sameOrigin: boolean): string | null {
  const pageUrl = new URL(RLS().requestUrl!);
  if (sameOrigin) return pageUrl.href;
  const targetUrl = new URL(interceptedUrl, pageUrl);
  if (pageUrl.protocol === 'https:' && targetUrl.protocol !== 'https:') return null; // downgrade
  return `${pageUrl.origin}/`;
}

function shouldForwardCookies(url: string, init: VersoFetchInit, forceForwardRequestCookies?: boolean): boolean {
  if (init?.credentials === 'omit') return false; // leaning towards security in this edge case
  return (
    init?.credentials === 'include' ||
    forceForwardRequestCookies ||
    isSameOriginUrl(url)
  );
}

function isSameOriginUrl(urlString: string): boolean {
  if (isRootRelativeUrl(urlString)) return true;
  const url = new URL(urlString, RLS().requestOrigin);
  if (url.origin === RLS().requestOrigin) return true;
  return false;
}

// '.invalid' TLD is reserved; RFC 2606
const SENTINEL_URL = 'http://verso.invalid';

// root-relative, aka path-absolute
function isRootRelativeUrl(url: string): boolean {
  // protocol-relative urls start with `//` but contain a host
  return url.startsWith('/') && new URL(url, SENTINEL_URL).origin === SENTINEL_URL;
}
