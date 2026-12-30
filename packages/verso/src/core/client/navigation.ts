import {exhaustive} from "../../util/invariant";
import {didAbort, getAbortPromise, initAbort} from "../common/abort";
import {MAX_RECURSIVE_DEPTH} from "../common/constants";
import type {StandardizedPage} from "../common/handler/Page";
import {statusForbidsBody} from "../common/httpStatusUtil";
import {startClientRLS} from "../common/RequestLocalStorage";
import type {Resolver} from "../common/resolver";
import {setWindowLocation} from "./location";
import {isInterruption, TaskRunner} from "./task";

export type StartNavigation = (signal: AbortSignal) => Request;
export type CommitNavigation = (result: PageResolution) => Promise<void>;
export type PageResolution = {
  page: StandardizedPage;
  routeName: string;
  url: string; // for clientside 3XX redirects
};

export type NavigationState = |
  {
    status: 'pending';
    requestedUrl: string;
    // TODO direction: NavigationDirection;
  } | {
    status: 'idle',
    routeName: string;
    location: string;
  };

type ResolutionHooks = {
  onPreResolve: (req: Request) => void;
  onFailResolve: () => void;
  onPreCommit: (resolution: PageResolution) => void;
  onPostCommit: (resolution: PageResolution) => void;
};

export class ClientNavigationManager {
  private waitForPendingDfd: PromiseWithResolvers<void>;
  private waitForIdleDfd: PromiseWithResolvers<void>;
  private taskRunner: TaskRunner;
  private listeners: Set<() => void>;
  private state: NavigationState | null;
  private lastIdleState: NavigationState | null;
  private didStartHydration: boolean;
  private didFinishInitialLoad: boolean;

  constructor(private resolver: Resolver) {
    this.taskRunner = new TaskRunner({
      onActive: () => {
        this.markNavigationStart();
      },
      onIdle: () => {
        this.markNavigationEnd();
      },
    });
    this.listeners = new Set();
    this.didStartHydration = false;
    this.didFinishInitialLoad = false;
    this.state = null; // null until hydration commit
    this.lastIdleState = null;
    this.waitForPendingDfd = Promise.withResolvers();
    this.waitForPendingDfd.resolve();
    this.waitForIdleDfd = Promise.withResolvers();
    window.__versoNavigation = {
      // for playwright tests, etc
      waitForIdle: async () => {
        await this.waitForIdleDfd.promise;
      },
      waitForNextIdle: async () => {
        await this.waitForPendingDfd.promise;
        await this.waitForIdleDfd.promise;
      },
    };
  }

  async requestNavigation(start: StartNavigation, commit: CommitNavigation) {
    const task = () => {
      const isHydration = !this.didStartHydration;
      this.didStartHydration = true;
      const {
        onPreResolve,
        onFailResolve,
        onPreCommit,
        onPostCommit,
      } = this.getNavigationHooks(isHydration);
      startClientRLS();
      const abortController = new AbortController();
      const { signal } = abortController;
      initAbort(signal);
      const req = start(signal);
      onPreResolve(req);
      const promise = this.getPageResolution(req)
        .then(async (resolution) => {
          if (req.signal.aborted) {
            // a new navigation was triggered; don't commit this one
            throw req.signal.reason;
          }
          onPreCommit(resolution);
          await commit(resolution);
          onPostCommit(resolution);
        }, (err) => {
          onFailResolve();
          throw err;
        });
      return {
        promise,
        interrupt: () => {
          abortController.abort(new Error('interrupted by subsequent navigation'));
        },
      };
    }
    try {
      await this.taskRunner.runTask(task);
    } catch (e) {
      if (isInterruption(e)) {
        // swallow
        return;
      }
      throw e;
    }
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState(): NavigationState {
    if (!this.state) {
      throw new Error("Cannot access navigation state prior to hydration");
    }
    return this.state;
  }

  private getNavigationHooks(isHydration: boolean): ResolutionHooks {
    if (isHydration) {
      // the way we update the navigator state is different for hydration.
      return {
        // in the hydration pass, the navigator is 'idle', because we are just
        // filling in the static server render, not doing an SPA transition.
        onPreResolve: () => {},
        onFailResolve: () => {},
        onPreCommit: (resolution) => {
          // we don't know the final route name or url until the resolver comes
          // back.
          this.setIdle(resolution);
        },
        onPostCommit: () => {},
      };
    } else {
      // during navigations, we go pending right away, and then settle to idle
      // once finished.
      return {
        onPreResolve: (req) => {
          this.setPending(req.url);
        },
        onFailResolve: () => {
          if (!didAbort() && this.lastIdleState) {
            this.state = this.lastIdleState;
            this.emit();
          }
        },
        onPreCommit: () => {},
        onPostCommit: (resolution) => {
          if (!didAbort()) {
            // only go idle if we didn't get interrupted by a newer navigation.
            this.setIdle(resolution);
          }
        },
      };
    }
  }

  private setPending(requestedUrl: string) {
    this.state = {
      status: 'pending',
      requestedUrl,
    };
    this.emit();
  }

  private setIdle({ routeName, url }: PageResolution) {
    this.state = {
      status: 'idle',
      routeName,
      location: url,
    };
    this.lastIdleState = this.state;
    this.emit();
  }

  private emit() {
    this.listeners.forEach((listener) => listener());
  }

  /**
   * Wrapper around Resolver.resolveRoute() tailored to ClientController
   */
  private async getPageResolution(req: Request, depth = 1): Promise<PageResolution> {
    if (depth > MAX_RECURSIVE_DEPTH) {
      throw new Error('max resolution depth exceeded!');
    }
    const resolution = await this.resolver.resolveRoute(req);
    switch (resolution.kind) {
      case 'not-found':
        throw new Error('[verso] Failed to resolve route: no route matched the request');
      case 'error':
        throw new Error('[verso] Error during route resolution', { cause: resolution.cause });
      case 'response': {
        const { statusCode } = resolution;
        if (statusForbidsBody(statusCode)) {
          throw new Error(`[verso] Cannot navigate to route because it has no contents; returned HTTP status code ${statusCode}`);
        }
        // logic continues below
        break;
      }
      default:
        exhaustive(resolution);
    }
    const { routeName, redirectLocation, handler } = resolution;
    if (redirectLocation) {
      const url = new URL(redirectLocation, window.location.origin);
      if (url.origin === window.location.origin) {
        if (req.signal.aborted) {
          // don't follow the redirect if there's a new navigation about to run
          throw req.signal.reason;
        }
        const newReq = new Request(redirectLocation, {
          // if we're in hydrate, the controller will bail out as soon as we
          // come back with a different url. so we can assume we're in
          // navigate. in this case, we know the request is a GET and that
          // there's no body.
          signal: req.signal,
        });
        console.info(`[verso] Following redirect to ${redirectLocation}`);
        return await this.getPageResolution(newReq, depth + 1);
      } else {
        // TODO: log a loud error if this happens during hydration, since that
        // indicates a non-isomorphic case?
        console.info(`[verso] Following cross-origin redirect to ${redirectLocation}`);
        setWindowLocation(redirectLocation);
        // return the abort promise instead of an unresolvable promise only in
        // case the redirect is to a resource that doesn't immediately unload
        // the page, like a download or a 204
        return getAbortPromise();
      }
    }
    if (handler.type !== 'page') {
      throw new Error(`client-side navigation only supports page handlers, got ${handler.type}`);
    }
    return {
      page: handler,
      routeName,
      url: new URL(req.url, window.location.origin).href,
    };
  }

  private markNavigationStart() {
    this.waitForPendingDfd.resolve();
    if (!this.didFinishInitialLoad) {
      // we already primed the idle dfd in the constructor
      return;
    }
    this.waitForIdleDfd = Promise.withResolvers();
  }

  private markNavigationEnd() {
    this.waitForIdleDfd.resolve();
    this.waitForPendingDfd = Promise.withResolvers();
    this.didFinishInitialLoad = true;
  }

}
