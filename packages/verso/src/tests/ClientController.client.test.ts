import { describe, test, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { createElement, type ReactElement } from 'react';
import type { ClientManifest } from '@verso-js/contract';

// createRoot is not used on the hydrate path. It is mocked only because the
// controller's module graph imports it.
const { hydrateRoot, createRoot } = vi.hoisted(() => ({
  hydrateRoot: vi.fn(),
  createRoot: vi.fn(),
}));
vi.mock('react-dom/client', () => ({ hydrateRoot, createRoot }));

const { nativeFetch } = vi.hoisted(() => ({ nativeFetch: vi.fn() }));
vi.mock('../core/common/fetch/nativeFetch', () => ({ nativeFetch }));

import { ClientController, type NavigateOptions } from '../core/client/controller';
import { VERSO_HISTORY_FRAME_KEY } from '../core/client/history';
import { Resolver, type RouteResolution } from '../core/common/resolver';
import type { StandardizedPage } from '../core/common/handler/Page';
import { Root } from '../core/common/components/Root';
import { getRLS } from '../core/common/RequestLocalStorage';
import type { ClientSettings } from '../core/config';
import {
  VersoPipe,
  REQUEST_DATA_KEY,
  FETCH_CACHE_KEY,
  FN_HYDRATE_ROOTS_UP_TO,
  FN_SIGNAL_END_OF_ELEMENTS,
  FN_RECEIVE_LATE_DATA_ARRIVAL,
  FN_ABORT_HYDRATION,
  FN_SIGNAL_END_OF_DATA,
  type VersoPipeSchema,
} from '../core/common/VersoPipe';
import { Fetch } from '../core/common/fetch/Fetch';
import type { CacheableRequest, CacheEntryData, DehydratedCache } from '../core/common/fetch/cache';
import {
  PAGE_ROOT_ELEMENT_ATTR,
  PAGE_ELEMENT_TOKEN_IDX_ATTR,
  PAGE_HEADER_LINK_ELEMENT_ATTR,
  PAGE_HEADER_META_ELEMENT_ATTR,
} from '../core/common/constants';
import {tick} from './util/promise';
import {stubPage} from './helpers/stubHandlers';

function execPipeScript(html: string) {
  const js = html.slice('<script>'.length, -'</script>'.length);
  new Function('window', js)(window);
}
const writer = VersoPipe.writer(execPipeScript);

type RequestData = VersoPipeSchema['data'][typeof REQUEST_DATA_KEY];

const requestDataFor = (url: string): RequestData => ({ method: 'GET', url, body: null });

// pass null to leave a value out of the pipe
function setupPipe(
  fetchCache: DehydratedCache | null = {},
  // the url must match window.location for hydration to proceed
  requestData: RequestData | null = requestDataFor(window.location.href),
) {
  writer.init();
  if (requestData) writer.writeValue(REQUEST_DATA_KEY, requestData);
  if (fetchCache) writer.writeValue(FETCH_CACHE_KEY, fetchCache);
}

const hydrateUpTo = (n: number) => writer.callFn(FN_HYDRATE_ROOTS_UP_TO, [n]);
const signalEndOfElements = () => writer.callFn(FN_SIGNAL_END_OF_ELEMENTS, []);
const signalEndOfData = () => writer.callFn(FN_SIGNAL_END_OF_DATA, []);
const abortHydration = () => writer.callFn(FN_ABORT_HYDRATION, []);
const lateArrival = (req: CacheableRequest, data: CacheEntryData) =>
  writer.callFn(FN_RECEIVE_LATE_DATA_ARRIVAL, [req, data]);

function makeControllerWithResolver() {
  const resolver = new Resolver({}, () => null, []);
  const resolveRoute = vi.spyOn(resolver, 'resolveRoute');
  const settings: ClientSettings = { reuseDom: false };
  return { controller: new ClientController(resolver, null, settings), resolveRoute };
}

const homePage = (getElements: () => ReactElement[]): RouteResolution => ({
  kind: 'response',
  routeName: 'home',
  statusCode: 200,
  handler: stubPage(getElements),
});

function makeController(getElements: () => ReactElement[]) {
  const { controller, resolveRoute } = makeControllerWithResolver();
  resolveRoute.mockResolvedValue(homePage(getElements));
  return controller;
}

// resolveRoute is mocked, so nothing unlocks Fetch. unlock it as the real
// resolver does, then fetch.
function unlockedFetch(url: string): Promise<Response> {
  Fetch.unlock();
  return Fetch.fetch(url);
}

const frame = (options: NavigateOptions) => ({ [VERSO_HISTORY_FRAME_KEY]: { options } });

function plantRoot(i: number): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute(PAGE_ROOT_ELEMENT_ATTR, '');
  el.setAttribute(PAGE_ELEMENT_TOKEN_IDX_ATTR, String(i));
  document.body.appendChild(el);
  return el;
}

const cachedEntry = (text: string): DehydratedCache[string][number] => ({
  aux: { method: 'GET', query: '', body: null },
  data: { response: { body: { text }, status: 200 }, error: null, requesters: 1 },
});

const pendingEntry = (): DehydratedCache[string][number] => ({
  aux: { method: 'GET', query: '', body: null },
  data: { response: null, error: null, requesters: 1 },
});

let addEventListener: MockInstance<typeof window.addEventListener>;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  Reflect.deleteProperty(window, '__versoPipe');
  hydrateRoot.mockReset();
  hydrateRoot.mockImplementation(() => ({ render: vi.fn(), unmount: vi.fn() }));
  nativeFetch.mockReset();
  addEventListener = vi.spyOn(window, 'addEventListener');
});

afterEach(() => {
  // hydrate() adds a popstate listener, and HistoryManager has no way to remove
  // it. remove the listeners here, so a later popstate does not navigate the
  // controllers of earlier tests. do this before restoreAllMocks, which clears
  // the recorded calls.
  for (const [type, listener] of addEventListener.mock.calls) {
    window.removeEventListener(type, listener);
  }
  vi.restoreAllMocks();
  // navigate tests change the url, and setupPipe reads it
  history.replaceState(null, '', '/');
});

describe('ClientController', () => {
  describe('hydrate', () => {
    describe('Hydration ordering', () => {
      test('roots hydrate in document order', async () => {
        setupPipe();
        const nodes = [plantRoot(0), plantRoot(1)];
        const controller = makeController(() => [createElement('div', {}, 'A'), createElement('div', {}, 'B')]);

        const hydrating = controller.hydrate();
        await tick();

        hydrateUpTo(1);
        signalEndOfElements();
        await hydrating;

        expect(hydrateRoot).toHaveBeenCalledTimes(2);
        expect(hydrateRoot.mock.calls[0]![0]).toBe(nodes[0]);
        expect(hydrateRoot.mock.calls[1]![0]).toBe(nodes[1]);
      });

      test('FN_HYDRATE_ROOTS_UP_TO triggers progressive hydration up to the specified index', async () => {
        setupPipe();
        plantRoot(0);
        plantRoot(1);
        const controller = makeController(() => [createElement('div', {}, 'A'), createElement('div', {}, 'B')]);

        const hydrating = controller.hydrate();
        await tick();

        hydrateUpTo(0);
        await tick();
        expect(hydrateRoot).toHaveBeenCalledTimes(1);

        hydrateUpTo(1);
        await tick();
        expect(hydrateRoot).toHaveBeenCalledTimes(2);

        signalEndOfElements();
        await hydrating;
      });

      test('all roots hydrated: the navigation manager settles to idle', async () => {
        setupPipe();
        plantRoot(0);
        const controller = makeController(() => [createElement('div', {}, 'A')]);

        const hydrating = controller.hydrate();
        await tick();

        let idled = false;
        void window.__versoNavigation.waitForIdle().then(() => { idled = true; });

        hydrateUpTo(0);
        await tick();
        expect(idled).toBe(false);

        signalEndOfElements();
        await hydrating;
        await tick();
        expect(idled).toBe(true);
      });
    });

    describe('Fetch cache integration', () => {
      test('dehydrated cache payload is rehydrated before any root hydrates', async () => {
        const fetchCache: DehydratedCache = { '/api/data': [cachedEntry('{"cached":true}')] };
        setupPipe(fetchCache);
        plantRoot(0);
        const controller = makeController(() => [createElement('div', {}, 'A')]);

        const clientInitSpy = vi.spyOn(Fetch, 'clientInit');

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        signalEndOfElements();
        await hydrating;

        expect(clientInitSpy).toHaveBeenCalledWith(fetchCache);
        expect(hydrateRoot).toHaveBeenCalledTimes(1);
        expect(clientInitSpy.mock.invocationCallOrder[0]!).toBeLessThan(
          hydrateRoot.mock.invocationCallOrder[0]!,
        );
      });

      test('cache hit during hydration returns server data without a network request', async () => {
        const fetchCache: DehydratedCache = { '/api/data': [cachedEntry('{"cached":true}')] };
        setupPipe(fetchCache);
        plantRoot(0);

        let fetchPromise!: Promise<Response>;
        const controller = makeController(() => {
          fetchPromise = unlockedFetch('/api/data');
          return [createElement('div', {}, 'A')];
        });

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        signalEndOfElements();
        await hydrating;

        const res = await fetchPromise;
        expect(await res.text()).toBe('{"cached":true}');
        expect(nativeFetch).not.toHaveBeenCalled();
      });
    });

    describe('Late arrival handling', () => {
      test('FN_RECEIVE_LATE_DATA_ARRIVAL resolves a pending client-side fetch promise', async () => {
        const fetchCache: DehydratedCache = { '/api/late': [pendingEntry()] };
        setupPipe(fetchCache);
        plantRoot(0);

        let latePromise!: Promise<Response>;
        const controller = makeController(() => {
          latePromise = unlockedFetch('/api/late');
          return [createElement('div', {}, 'A')];
        });

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        await tick();

        lateArrival(
          { url: '/api/late', method: 'GET', body: null },
          { response: { body: { text: '{"late":true}' }, status: 200 }, error: null, requesters: 1 },
        );

        const res = await latePromise;
        expect(await res.text()).toBe('{"late":true}');

        void hydrating; // never settles, because FN_SIGNAL_ROOTS_COMPLETE is not sent
      });

      test('late arrival after roots complete (before end-of-data) is delivered through the pipe', async () => {
        const fetchCache: DehydratedCache = { '/api/late': [pendingEntry()] };
        setupPipe(fetchCache);
        plantRoot(0);

        let latePromise!: Promise<Response>;
        const controller = makeController(() => {
          latePromise = unlockedFetch('/api/late');
          return [createElement('div', {}, 'A')];
        });

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        signalEndOfElements();
        await hydrating;

        lateArrival(
          { url: '/api/late', method: 'GET', body: null },
          { response: { body: { text: '{"late":true}' }, status: 200 }, error: null, requesters: 1 },
        );

        const res = await latePromise;
        expect(await res.text()).toBe('{"late":true}');
      });

      test('FN_SIGNAL_END_OF_DATA removes the pipe global', async () => {
        setupPipe();
        plantRoot(0);
        const controller = makeController(() => [createElement('div', {}, 'A')]);

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        signalEndOfElements();
        await hydrating;
        expect('__versoPipe' in window).toBe(true);

        signalEndOfData();
        await tick();
        expect('__versoPipe' in window).toBe(false);
      });
    });

    describe('Abort and error recovery', () => {
      test('abortHydration via pipe skips pending roots; already-hydrated roots remain functional', async () => {
        setupPipe();
        plantRoot(0);
        plantRoot(1);
        const controller = makeController(() => [createElement('div', {}, 'A'), createElement('div', {}, 'B')]);

        const hydrating = controller.hydrate();
        await tick();

        hydrateUpTo(0);
        await tick();
        expect(hydrateRoot).toHaveBeenCalledTimes(1);
        const root0 = hydrateRoot.mock.results[0]!.value as { unmount: ReturnType<typeof vi.fn> };

        abortHydration();
        signalEndOfElements();
        await hydrating;

        expect(hydrateRoot).toHaveBeenCalledTimes(1);
        expect(root0.unmount).not.toHaveBeenCalled();
      });

      // e.g. a browser extension or an html optimizer removed it
      test('a root with no DOM node is logged; later roots still hydrate and hydration completes', async () => {
        setupPipe();
        const node1 = plantRoot(1); // no node for root 0
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const controller = makeController(() => [createElement('div', {}, 'A'), createElement('div', {}, 'B')]);

        let settled = false;
        const hydrating = controller.hydrate().then(() => { settled = true; });
        await tick();
        hydrateUpTo(1);
        signalEndOfElements();
        await tick();

        expect(settled).toBe(true);
        expect(errSpy).toHaveBeenCalledWith('[verso] error hydrating root 0: DOM node not found; skipping');
        expect(hydrateRoot).toHaveBeenCalledTimes(1);
        expect(hydrateRoot.mock.calls[0]![0]).toBe(node1);
        await hydrating;
      });
    });

    describe('URL mismatch', () => {
      const otherUrl = () => new URL('/c', window.location.href).href;

      test('when the browser moved to another frame before bootstrap, navigates there with the options of that frame', async () => {
        history.replaceState(frame({ reuseDom: false }), '', '/b');
        setupPipe({}, requestDataFor(otherUrl()));
        const controller = makeController(() => []);
        const navigate = vi.spyOn(controller, 'navigate').mockResolvedValue();

        await controller.hydrate();

        expect(navigate).toHaveBeenCalledWith(window.location.href, 'POP', { reuseDom: false });
      });

      test('when the browser moved to a frame without verso options, logs an error and does not navigate', async () => {
        history.replaceState(null, '', '/b');
        setupPipe({}, requestDataFor(otherUrl()));
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const controller = makeController(() => []);
        const navigate = vi.spyOn(controller, 'navigate').mockResolvedValue();

        await controller.hydrate();

        expect(errSpy).toHaveBeenCalledWith('[verso] history frame was not verso-stamped! how did we get here? bailing out.');
        expect(navigate).not.toHaveBeenCalled();
      });

      test('a client redirect that the server did not do rejects', async () => {
        setupPipe();
        vi.spyOn(console, 'info').mockImplementation(() => {}); // redirect log
        const { controller, resolveRoute } = makeControllerWithResolver();
        resolveRoute
          .mockResolvedValueOnce({ kind: 'response', routeName: 'redirect', statusCode: 302, redirectLocation: '/elsewhere', handler: stubPage(() => []) })
          .mockResolvedValueOnce(homePage(() => []));

        await expect(controller.hydrate()).rejects.toThrow('resolved URL did not match current URL');
      });
    });

    describe('Missing pipe values', () => {
      test('missing request data logs errors, and hydrates the current url with GET', async () => {
        setupPipe({}, null);
        plantRoot(0);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { controller, resolveRoute } = makeControllerWithResolver();
        resolveRoute.mockResolvedValue(homePage(() => [createElement('div', {}, 'A')]));

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        signalEndOfElements();
        await hydrating;

        expect(errSpy).toHaveBeenCalledWith('[verso] hydration error: missing http method! assuming GET');
        expect(errSpy).toHaveBeenCalledWith('[verso] hydration error: missing request url! assuming window.location.href');
        const req = resolveRoute.mock.calls[0]![0];
        expect(req.method).toBe('GET');
        expect(req.url).toBe(window.location.href);
        expect(hydrateRoot).toHaveBeenCalledTimes(1);
      });

      test('a missing fetch cache logs an error, and fetch() calls go to the network', async () => {
        setupPipe(null);
        plantRoot(0);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        nativeFetch.mockResolvedValue(new Response('network'));
        let fetchPromise!: Promise<Response>;
        const controller = makeController(() => {
          fetchPromise = unlockedFetch('/api/data');
          return [createElement('div', {}, 'A')];
        });

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        signalEndOfElements();
        await hydrating;

        expect(errSpy).toHaveBeenCalledWith('[verso] hydration error: missing fetch cache! fetch() calls will be re-executed');
        expect(await (await fetchPromise).text()).toBe('network');
      });
    });

    describe('Request replay', () => {
      // hydrates one root, and returns the request that the resolver got
      async function hydrateWith(requestData: RequestData): Promise<Request> {
        setupPipe({}, requestData);
        plantRoot(0);
        const { controller, resolveRoute } = makeControllerWithResolver();
        resolveRoute.mockResolvedValue(homePage(() => [createElement('div', {}, 'A')]));

        const hydrating = controller.hydrate();
        await tick();
        hydrateUpTo(0);
        signalEndOfElements();
        await hydrating;

        expect(resolveRoute).toHaveBeenCalledTimes(1);
        return resolveRoute.mock.calls[0]![0];
      }

      test('a POST page load replays its method and text body', async () => {
        const req = await hydrateWith({ method: 'POST', url: window.location.href, body: { text: 'a=1' } });
        expect(req.method).toBe('POST');
        expect(req.url).toBe(window.location.href);
        expect(await req.text()).toBe('a=1');
      });

      test('a POST page load replays a binary body as the same bytes', async () => {
        const bytes = new Uint8Array([0, 1, 254, 255]);
        const req = await hydrateWith({
          method: 'POST',
          url: window.location.href,
          body: { text: bytes.toBase64(), isBinary: true },
        });
        expect(new Uint8Array(await req.arrayBuffer())).toEqual(bytes);
      });
    });
  });

  describe('navigate', () => {
    // in prod, the transition needs the route in the manifest. no stylesheets,
    // because jsdom never fires load for a <link>.
    const noAssets = { scripts: [], stylesheets: [] };
    const manifest: ClientManifest = {
      global: noAssets,
      routes: { a: noAssets, b: noAssets, c: noAssets },
    };

    function makeNavController(settings: ClientSettings = { reuseDom: false }) {
      const resolver = new Resolver({}, () => null, []);
      const resolveRoute = vi.spyOn(resolver, 'resolveRoute');
      const controller = new ClientController(resolver, manifest, settings);
      return { controller, resolveRoute };
    }

    function pageAt(routeName: string, page: Partial<StandardizedPage> = {}): RouteResolution {
      return { kind: 'response', routeName, statusCode: 200, handler: { ...stubPage(() => []), ...page } };
    }

    function redirectTo(redirectLocation: string): RouteResolution {
      return { kind: 'response', routeName: 'redirect', statusCode: 302, redirectLocation, handler: stubPage(() => []) };
    }

    // jsdom fires popstate for history.back() in a later task
    async function goBack() {
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      history.back();
      await popped;
    }

    beforeEach(() => {
      // a push removes the forward entries that earlier tests left, so a
      // later push always adds 1 to history.length
      history.pushState(null, '', '/');
      vi.spyOn(console, 'info').mockImplementation(() => {}); // redirect logs
    });

    describe('history', () => {
      test('a PUSH stamps the outgoing frame and pushes a frame with the navigation options', async () => {
        const { controller, resolveRoute } = makeNavController({ reuseDom: false });
        history.replaceState(frame({ reuseDom: false }), '', '/a');
        const lengthBefore = history.length;
        resolveRoute.mockResolvedValueOnce(pageAt('b'));

        await controller.navigate('/b', 'PUSH', { reuseDom: true });

        expect(window.location.pathname).toBe('/b');
        expect(history.length).toBe(lengthBefore + 1);
        expect(history.state).toEqual(frame({ reuseDom: true }));
        await goBack();
        expect(window.location.pathname).toBe('/a');
        expect(history.state).toEqual(frame({ reuseDom: true }));
      });

      test('a PUSH without options uses the ClientSettings', async () => {
        const { controller, resolveRoute } = makeNavController({ reuseDom: false });
        history.replaceState(frame({ reuseDom: true }), '', '/a');
        resolveRoute.mockResolvedValueOnce(pageAt('b'));

        await controller.navigate('/b', 'PUSH');

        expect(history.state).toEqual(frame({ reuseDom: false }));
        await goBack();
        expect(history.state).toEqual(frame({ reuseDom: false }));
      });

      test('a PUSH that resolves to a redirect pushes the redirect target', async () => {
        const { controller, resolveRoute } = makeNavController();
        history.replaceState(frame({ reuseDom: false }), '', '/a');
        const lengthBefore = history.length;
        resolveRoute.mockResolvedValueOnce(redirectTo('/c')).mockResolvedValueOnce(pageAt('c'));

        await controller.navigate('/b', 'PUSH');

        expect(window.location.pathname).toBe('/c');
        expect(history.length).toBe(lengthBefore + 1);
      });

      test('a POP to the current url does not change the history', async () => {
        const { controller, resolveRoute } = makeNavController();
        // the frame the browser popped into
        history.replaceState(frame({ reuseDom: false }), '', '/b');
        const stateBefore: unknown = history.state;
        const lengthBefore = history.length;
        resolveRoute.mockResolvedValueOnce(pageAt('b'));

        await controller.navigate('/b', 'POP', { reuseDom: false });

        expect(window.location.pathname).toBe('/b');
        expect(history.length).toBe(lengthBefore);
        expect(history.state).toEqual(stateBefore);
      });

      test('a POP that resolves to a redirect replaces the url and commits', async () => {
        const { controller, resolveRoute } = makeNavController();
        // the frame the browser popped into
        history.replaceState(frame({ reuseDom: false }), '', '/a');
        const stateBefore: unknown = history.state;
        const lengthBefore = history.length;
        resolveRoute.mockResolvedValueOnce(redirectTo('/c')).mockResolvedValueOnce(pageAt('c'));

        await controller.navigate('/a', 'POP', { reuseDom: false });

        expect(window.location.pathname).toBe('/c');
        expect(history.length).toBe(lengthBefore); // replaced, not pushed
        expect(history.state).toEqual(stateBefore); // the frame is kept
        expect(controller.getNavigationState()).toMatchObject({ status: 'idle', routeName: 'c' });
      });

      test('a failure before commit does not push a frame', async () => {
        const { controller, resolveRoute } = makeNavController();
        history.replaceState(frame({ reuseDom: false }), '', '/a');
        const lengthBefore = history.length;
        resolveRoute.mockRejectedValueOnce(new Error('boom'));

        await expect(controller.navigate('/b', 'PUSH')).rejects.toThrow('boom');

        expect(window.location.pathname).toBe('/a');
        expect(history.length).toBe(lengthBefore);
      });
    });

    describe('head and body', () => {
      test('replaces the title, the verso link tags, the meta tags, and the body classes', async () => {
        const { controller, resolveRoute } = makeNavController();
        document.title = 'Old title';
        // as the server renders them
        document.head.insertAdjacentHTML(
          'beforeend',
          `<meta charset="utf-8">`
          + `<link ${PAGE_HEADER_LINK_ELEMENT_ATTR} rel="canonical" href="/a">`
          + `<meta ${PAGE_HEADER_META_ELEMENT_ATTR} name="description" content="old">`,
        );
        // not verso's, so they stay
        const charset = document.head.querySelector('meta[charset]');
        const appLink = document.createElement('link');
        appLink.rel = 'preconnect';
        appLink.href = 'https://cdn.example.com';
        const appMeta = document.createElement('meta');
        appMeta.name = 'theme-color';
        appMeta.content = 'red';
        document.head.append(appLink, appMeta);
        document.body.className = 'old';
        resolveRoute.mockResolvedValueOnce(pageAt('b', {
          getTitle: () => 'New title',
          getLinkTags: () => [{ rel: 'canonical', href: '/b' }],
          getMetaTags: () => [{ name: 'description', content: 'new' }],
          getBodyClasses: () => ['x', 'y'],
        }));

        await controller.navigate('/b', 'PUSH');

        expect(document.title).toBe('New title');
        const versoLinks = [...document.head.querySelectorAll(`link[${PAGE_HEADER_LINK_ELEMENT_ATTR}]`)];
        expect(versoLinks.map((l) => l.getAttribute('href'))).toEqual(['/b']);
        const versoMetas = [...document.head.querySelectorAll(`meta[${PAGE_HEADER_META_ELEMENT_ATTR}]`)];
        expect(versoMetas.map((m) => [m.getAttribute('name'), m.getAttribute('content')])).toEqual([['description', 'new']]);
        expect(document.head.contains(charset)).toBe(true);
        expect(document.head.contains(appLink)).toBe(true);
        expect(document.head.contains(appMeta)).toBe(true);
        expect(document.body.className).toBe('x y');
      });

      test('a page with no title sets an empty title', async () => {
        const { controller, resolveRoute } = makeNavController();
        document.title = 'Old title';
        resolveRoute.mockResolvedValueOnce(pageAt('b'));

        await controller.navigate('/b', 'PUSH');

        expect(document.title).toBe('');
      });

      // a noscript meta tag has no effect while javascript runs
      test('does not add noscript meta tags, and leaves the noscript tags of the server', async () => {
        const { controller, resolveRoute } = makeNavController();
        // as the server renders it
        document.head.insertAdjacentHTML(
          'beforeend',
          `<noscript><meta ${PAGE_HEADER_META_ELEMENT_ATTR} name="robots" content="server"></noscript>`,
        );
        const serverNoscript = document.head.querySelector('noscript');
        resolveRoute.mockResolvedValueOnce(pageAt('b', {
          getMetaTags: () => [{ name: 'robots', content: 'client', noscript: true }],
        }));

        await controller.navigate('/b', 'PUSH');

        expect([...document.head.querySelectorAll('noscript')]).toEqual([serverNoscript]);
        expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
      });
    });

    test('an interrupted commit does not let its root when-promise use the RLS of the next navigation', async () => {
      const { controller, resolveRoute } = makeNavController();
      const RLS = getRLS<{ owner?: string }>();
      const gateA = Promise.withResolvers<void>();
      const gateB = Promise.withResolvers<void>();
      let ownerSeenByB: string | undefined;
      let committingA = false;
      // app code in a root of A that runs after B started
      const whenA = async () => {
        await gateA.promise;
        RLS().owner = 'A';
      };
      resolveRoute
        .mockResolvedValueOnce(pageAt('a', {
          getElements: () => {
            committingA = true;
            return [createElement(Root, { when: whenA(), children: createElement('div', {}, 'A') })];
          },
        }))
        .mockImplementationOnce(async () => {
          RLS().owner = 'B';
          await gateB.promise;
          ownerSeenByB = RLS().owner;
          return pageAt('b');
        });

      const navA = controller.navigate('/a', 'PUSH');
      await vi.waitFor(() => expect(committingA).toBe(true));
      const navB = controller.navigate('/b', 'PUSH');
      await tick(); // enough for B to start, if it does not wait for A
      gateA.resolve();
      await tick();
      gateB.resolve();
      await navB;
      await navA;

      expect(ownerSeenByB).toBe('B');
    });

    test.each([
      ['before', true],
      ['after', false],
    ])('an interrupted hydration does not let its root when-promise use the RLS of the next navigation (the node arrives %s the abort)', async (_, nodeBeforeAbort) => {
      const { controller, resolveRoute } = makeNavController();
      setupPipe();
      plantRoot(0);
      const RLS = getRLS<{ owner?: string }>();
      const gateA = Promise.withResolvers<void>();
      const gateB = Promise.withResolvers<void>();
      let ownerSeenByB: string | undefined;
      let committingA = false;
      // app code in a root of the hydrated page that runs after B started
      const whenA = async () => {
        await gateA.promise;
        RLS().owner = 'A';
      };
      resolveRoute
        .mockResolvedValueOnce(pageAt('a', {
          getElements: () => {
            committingA = true;
            return [createElement(Root, { when: whenA(), children: createElement('div', {}, 'A') })];
          },
        }))
        .mockImplementationOnce(async () => {
          RLS().owner = 'B';
          await gateB.promise;
          ownerSeenByB = RLS().owner;
          return pageAt('b');
        });

      const hydrating = controller.hydrate();
      await vi.waitFor(() => expect(committingA).toBe(true));
      // the render waits for whenA in both cases
      if (nodeBeforeAbort) hydrateUpTo(0);
      const navB = controller.navigate('/b', 'PUSH');
      await tick();
      // the server keeps streaming after the abort
      if (!nodeBeforeAbort) hydrateUpTo(0);
      signalEndOfElements();
      await tick(); // enough for B to start, if it does not wait for A
      gateA.resolve();
      await tick();
      gateB.resolve();
      await navB;
      await hydrating;

      expect(ownerSeenByB).toBe('B');
      expect(hydrateRoot).not.toHaveBeenCalled();
    });

    test('a navigation does not read the hydration fetch cache', async () => {
      const { controller, resolveRoute } = makeNavController();
      Fetch.clientInit({ '/api/data': [cachedEntry('cached')] });
      nativeFetch.mockResolvedValue(new Response('network'));
      let fetchPromise!: Promise<Response>;
      resolveRoute.mockResolvedValueOnce(pageAt('b', {
        getElements: () => {
          fetchPromise = unlockedFetch('/api/data');
          return [];
        },
      }));

      await controller.navigate('/b', 'PUSH');

      expect(await (await fetchPromise).text()).toBe('network');
    });

    describe('popstate', () => {
      // hydrate() installs the popstate listener
      async function hydrated() {
        const { controller, resolveRoute } = makeNavController();
        setupPipe();
        resolveRoute.mockResolvedValueOnce(pageAt('a'));
        const hydrating = controller.hydrate();
        await tick();
        signalEndOfElements();
        await hydrating;
        return controller;
      }

      function popInto(url: string, options: NavigateOptions) {
        history.pushState(frame(options), '', url);
        window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      }

      test('a popstate into a verso frame navigates with the frame options', async () => {
        const controller = await hydrated();
        const navigate = vi.spyOn(controller, 'navigate').mockResolvedValue();

        popInto('/b?q=1', { reuseDom: false });

        await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/b?q=1', 'POP', { reuseDom: false }));
      });

      test('a failed popstate navigation is logged', async () => {
        const controller = await hydrated();
        const err = new Error('nav failed');
        vi.spyOn(controller, 'navigate').mockRejectedValue(err);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        popInto('/b', { reuseDom: false });

        await vi.waitFor(() => expect(errSpy).toHaveBeenCalledWith('[verso] navigation failed', err));
      });
    });
  });
});
