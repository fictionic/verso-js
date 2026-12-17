import {getLinkTagAttrs, getMetaTagAttrs, setNodeAttrs, type MetaTag} from "../common/handler/Page";
import {hydrateRoot} from "react-dom/client";
import {TOKEN, tokenizeElements} from "../common/tokenizeElements";
import {scheduleRootRender} from "../common/components/Root";
import {
  PAGE_ELEMENT_TOKEN_IDX_ATTR,
  PAGE_HEADER_LINK_ELEMENT_ATTR,
  PAGE_HEADER_META_ELEMENT_ATTR,
  PAGE_ROOT_ELEMENT_ATTR,
} from "../common/constants";
import {
  FETCH_CACHE_KEY,
  FN_ABORT_HYDRATION,
  FN_HYDRATE_ROOTS_UP_TO,
  FN_RECEIVE_LATE_DATA_ARRIVAL,
  FN_RECEIVE_LATE_DATA_EVICTION,
  FN_SIGNAL_END_OF_DATA,
  FN_SIGNAL_END_OF_ELEMENTS,
  REQUEST_DATA_KEY,
  VersoPipe,
} from "../common/VersoPipe";
import {Fetch} from "../common/fetch/Fetch";
import {StyleTransitioner} from "./transitioners/styles";
import { ScriptTransitioner } from "./transitioners/scripts";
import {HistoryManager, type NavigationDirection, type OnPopState} from "./history";
import {ClientNavigationManager, type StartNavigation, type CommitNavigation} from "./navigation";
import {BodyElementTransitioner} from "./transitioners/body";
import {ReactRootManager} from "./roots";
import {flushSync} from "react-dom";
import type {Resolver} from "../common/resolver";
import {stripUrlHash} from "./url";
import type {ClientSettings} from "../config";
import {unmarshallBody} from "../common/util/body";
import type {ClientManifest} from "@verso-js/contract";
import {didAbort} from "../common/abort";
import {exhaustive} from "../../util/invariant";

let self: ClientController | null = null;
export function getClientController(): ClientController {
  if (!self) {
    throw new Error('ClientController not initialized!');
  }
  return self;
}

export type NavigateOptions = {
  reuseDom: boolean;
}

export class ClientController {
  private styleTransitioner: StyleTransitioner;
  private scriptTransitioner: ScriptTransitioner;
  private historyManager: HistoryManager;
  private reactRootManager: ReactRootManager;
  private navigationManager: ClientNavigationManager;

  constructor(resolver: Resolver, manifest: ClientManifest | null, private settings: ClientSettings) {
    this.styleTransitioner = new StyleTransitioner(manifest);
    this.scriptTransitioner = new ScriptTransitioner();
    const onPopToVersoState: OnPopState = async (url, options) => {
      try {
        await this.navigate(url, 'POP', options);
      } catch (err) {
        console.error("[verso] navigation failed", err);
      }
    };
    this.historyManager = new HistoryManager(onPopToVersoState);
    this.reactRootManager = new ReactRootManager();
    this.navigationManager = new ClientNavigationManager(resolver);
    self = this;
  }

  async hydrate() {
    // set up the listener right away, in case we need to interrupt hydration
    this.historyManager.installListener();

    // get the transitioners up to speed on the server render
    this.styleTransitioner.readServerStyles();
    this.scriptTransitioner.readServerScripts();

    const readablePipe = VersoPipe.reader();

    // first check the details of the server request
    const serverRequestData = readablePipe.readValue(REQUEST_DATA_KEY) ?? {};
    let { method, url } = serverRequestData;
    if (!method) {
      console.error("[verso] hydration error: missing http method! assuming GET");
      method = 'GET';
    }
    const currentUrl = stripUrlHash(window.location.href); // no hash server-side
    if (!url) {
      console.error("[verso] hydration error: missing request url! assuming window.location.href");
      url = currentUrl;
    }

    if (url !== currentUrl) {
      const options = this.historyManager.getNavigateOptions();
      if (!options) {
        console.error('[verso] history frame was not verso-stamped! how did we get here? bailing out.');
        return;
      }
      // the user navigated their browser to a different verso page before this
      // request bootstrapped. let's follow them.
      return await this.navigate(currentUrl, 'POP', options);
    }

    // mark the history frame as ours. we re-stamp on navigate, but we need this
    // upfront in case there's a userland pushstate before a verso navigation.
    // note that it's safe to reuse the dom here because the only way to pop to
    // this state is by doing a non-verso pushstate, then a popstate, which
    // means we're on the same page as before.
    // NOTE: we wait to do this after the URL mismatch checks because in the
    // case of a mismatch there is an existing verso frame that we shouldn't
    // clobber.
    this.historyManager.stampFrame({ reuseDom: true });

    // the hydration of each root is gated on two things: (1) the root's dom
    // node having been streamed down, and (2) the root's render having finished
    // clientside (which depends on the `when` promise having resolved). we
    // already have promises for each root's render (via scheduleRootRender),
    // but we need manually-controlled promises for the dom nodes. resolved in
    // response to signals sent from the server.
    type RootNodeResult = {
      kind: 'found';
      node: Element;
    } | {
      // the server told us that the node is there, but we can't find it in the
      // DOM. maybe an early script mucked with it, or maybe there was some
      // broken dangerouslySetInnerHTML going on, or something.
      kind: 'not-found';
    } | {
      // the node might be there, but we don't care, because we're starting a
      // new request.
      kind: 'aborted';
    };
    const rootDomNodeDfds: Array<PromiseWithResolvers<RootNodeResult>> = [];

    function abortHydration(startFromRootIndex: number = 0) {
      for (let i = startFromRootIndex; i < rootDomNodeDfds.length; i++) {
        // the server will continue to stream html, but we can stop waiting on
        // it; we won't be hydration any more roots.
        rootDomNodeDfds[i]?.resolve({ kind: 'aborted' });
        // (note that this is a sparse array.)
      }
    }

    const start: StartNavigation = (signal) => {
      const fetchCache = readablePipe.readValue(FETCH_CACHE_KEY);
      if (!fetchCache) {
        console.error("[verso] hydration error: missing fetch cache! fetch() calls will be re-executed");
      }
      Fetch.clientInit(fetchCache ?? {});

      signal.addEventListener('abort', () => abortHydration());

      const { body } = serverRequestData;

      return new Request(url, {
        method: method,
        body: unmarshallBody(body),
        signal, // cancel any fetch() requests that miss the cache
      });
    };

    const commit: CommitNavigation = async ({ page, url }) => {
      if (url !== currentUrl) {
        throw new Error("resolved URL did not match current URL! this indicates non-isomorphic behavior in getRouteDirective (the client returned a redirect, and the server did not). aborting hydration.");
      }

      const tokens = tokenizeElements(page.getElements());

      // page hydration isn't complete until all roots have hydrated. this
      // exists only so we can wait on it at the end.
      const rootHydrationPromises: Array<Promise<void>> = [];

      tokens.forEach((token, i) => {
        if (token.type === TOKEN.ROOT) {
          rootDomNodeDfds[i] = Promise.withResolvers();
          // we can start rendering below-the-fold roots before their dom nodes
          // have streamed in, but we have to wait to hydrate them.
          const { promise: renderPromise, attrs: _attrs } = scheduleRootRender(token.element, i);
          const hydrationPromise = rootDomNodeDfds[i].promise.then(async (result) => {
            // the render promise might hook into RLS. we have to wait for it
            // even if we never end up using it, to avoid a cross-request leak.
            const reactElement = await renderPromise;
            switch (result.kind) {
              case 'aborted':
                return;
              case 'not-found':
                console.error(`[verso] error hydrating root ${i}: DOM node not found; skipping`);
                return;
              case 'found':
                if (didAbort()) {
                  // the node might have been found before the abort signal
                  // was tripped.
                  return;
                }
                const { node } = result;
                // without flushSync, the concurrent scheduler could mount roots
                // out of order.
                // also note that react catches and reports its own errors.
                const reactRoot = flushSync(() => hydrateRoot(node, reactElement));
                this.reactRootManager.registerReactRoot(reactRoot, i);
                break;
              default:
                exhaustive(result);
            }
          });
          rootHydrationPromises.push(hydrationPromise);
        }
      });

      let nextRootIndex = 0;
      function hydrateRootsUpTo(index: number) {
        for (let i = nextRootIndex; i <= index; i++) {
          const dfd = rootDomNodeDfds[i];
          if (!dfd) {
            // not a root
            continue;
          }
          const node = document.querySelector(`[${PAGE_ROOT_ELEMENT_ATTR}][${PAGE_ELEMENT_TOKEN_IDX_ATTR}="${i}"]`);
          if (!node) {
            dfd.resolve({ kind: 'not-found' });
            continue;
          }
          dfd.resolve({ kind: 'found', node });
        }
        nextRootIndex = index + 1;
      };

      // we need to wait for all elements' DOM nodes to stream in before
      // proceeding with a client transition, otherwise things get real messy.
      // (though note that if the *server* request is aborted, some elements
      // might not be sent.)
      // TODO: or maybe it wouldn't be too hard to support transitioning out of
      // a partially-rendered page?
      const receivedEndOfElementsDfd = Promise.withResolvers<void>();

      readablePipe.onCallFn(FN_HYDRATE_ROOTS_UP_TO, hydrateRootsUpTo);
      readablePipe.onCallFn(FN_SIGNAL_END_OF_ELEMENTS, receivedEndOfElementsDfd.resolve);
      readablePipe.onCallFn(FN_RECEIVE_LATE_DATA_ARRIVAL, Fetch.getClientCache()!.receiveLateArrivalData);
      readablePipe.onCallFn(FN_RECEIVE_LATE_DATA_EVICTION, Fetch.getClientCache()!.receiveLateArrivalEviction);
      readablePipe.onCallFn(FN_ABORT_HYDRATION, () => abortHydration(nextRootIndex));
      readablePipe.onCallFn(FN_SIGNAL_END_OF_DATA, () => {
        readablePipe.destroy(); // TODO: also remove script tags from dom?
      });

      await Promise.all([
        ...rootHydrationPromises,
        receivedEndOfElementsDfd.promise,
      ]);
    };

    await this.navigationManager.requestNavigation(start, commit);
  }

  async navigate(requestedUrl: string, direction: NavigationDirection, _options?: Partial<NavigateOptions>): Promise<void> {
    const options = this.fillNavigateOptions(_options);
    if (direction === 'PUSH') {
      // stamp the outgoing frame with the history options used to navigate
      // away, so we can reuse them in case we popstate back.
      // TODO: ideally we would track the options for both the incoming and
      // outgoing navigations of each frame. currently this implementation
      // chooses the wrong options if the user goes A->B->C->Back->Back->Forward
      // (it picks the options for B->C for a navigation from A->B).
      // there is also the case of a popstate that skips links in the history
      // chain, but that is not possible to solve robustly.
      // react-server does not attempt to solve either of these.
      this.historyManager.stampFrame(options);
    }

    const start: StartNavigation = (signal) => {
      Fetch.clientInit(); // just initiate an empty cache, since Fetch assumes it'll exist
      return new Request(requestedUrl, {
        method: 'GET', // client navigations are always GET
        signal,
      });
    };

    const commit: CommitNavigation = async ({ page, routeName, url: resolvedUrl }) => {
      if (direction === 'PUSH') {
        // populate the new frame with the options that were used to navigate to
        // it. on the next navigation, we will overwrite the frame with the
        // options that were used to navigate away from it (see above).
        this.historyManager.pushFrame(resolvedUrl, options);
      } else if (direction === 'POP') {
        if (resolvedUrl !== stripUrlHash(window.location.href)) {
          // probably the user history-popped to a route that only now resolves
          // to a redirect, perhaps because of a session timeout. ensure the URL
          // bar is correct, then continue.
          this.historyManager.replaceFrame(resolvedUrl);
        }
      }

      // =header=
      document.title = await page.getTitle() ?? ''; // no way to unset title; technically sort of non-isomorphic

      // update links. can just blindly throw away old ones and add new ones
      document.querySelectorAll(`[${PAGE_HEADER_LINK_ELEMENT_ATTR}]`)
        .forEach(node => node.remove());
      const linkTags = await page.getLinkTags();
      linkTags.forEach((link) => {
        const node = document.createElement('link');
        setNodeAttrs(node, getLinkTagAttrs(link));
        document.head.appendChild(node);
      });

      // update meta tags. throw away old ones and add new ones.
      // some of them might be wrapped in noscript tags, but we can just leave
      // those alone, since they won't apply if javascript is enabled.
      document.head.querySelectorAll(`[${PAGE_HEADER_META_ELEMENT_ATTR}]`)
        .forEach(node => node.remove());
      const metaTags = await page.getMetaTags();
      metaTags.forEach((tag) => renderMetaTag(tag));

      // update styles. have to take care to avoid FOUC
      const stylesheets = await page.getStylesheets();
      const cleanupPreviousStyles = await this.styleTransitioner.transitionStyles(routeName, stylesheets);

      // update scripts. track each one and only add new ones
      const scripts = await page.getScripts();
      this.scriptTransitioner.transitionScripts(scripts);

      // =body=

      // classname
      const newBodyClasses = await page.getBodyClasses();
      document.body.className = newBodyClasses.join(' ');

      // elements
      const transitioner = new BodyElementTransitioner(this.reactRootManager, options);
      await transitioner.transitionElements(page.getElements());

      // finally clean up any unneeded stylesheets from the last route
      cleanupPreviousStyles();
    }

    await this.navigationManager.requestNavigation(start, commit);
  }

  subscribeToNavigation(listener: () => void) {
    return this.navigationManager.subscribe(listener);
  }

  getNavigationState() {
    return this.navigationManager.getState();
  }

  private fillNavigateOptions(options?: Partial<NavigateOptions>): NavigateOptions {
    return {
      ...this.settings,
      ...(options ?? {}),
    };
  }

}

function renderMetaTag(tag: MetaTag) {
  if (tag.noscript) {
    // no point in adding a tag that can't have an effect. we know javascript is
    // enabled if our code is running. this is arguably technically
    // non-isomorphic, but it does not affect behavior outside of raw HTML
    // inspection.
    return;
  }
  const meta = document.createElement('meta');
  for (const [k, v] of Object.entries(getMetaTagAttrs(tag))) {
    meta.setAttribute(k, v);
  }
  document.head.appendChild(meta);
}
