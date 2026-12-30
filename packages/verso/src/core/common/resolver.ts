import type {RoutesMap} from "../config";
import {createHandlerChain} from "./handler/chain";
import type {MiddlewareDefinition} from "./handler/Middleware";
import type {AnyStandardizedHandler, RouteDirective, RouteHandlerDefinition, RouteHandlerType} from "./handler/RouteHandler";
import {createRouter, routeAcceptsMethod, type RouteMatch, type Router} from "./router";
import type {MaybePromise} from "../../util/promise";
import {VersoRequest} from "./VersoRequest";
import {isRedirectStatus} from "./httpStatusUtil";
import {MAX_RECURSIVE_DEPTH} from "./constants";
import {getRLS} from "./RequestLocalStorage";
import {exhaustive} from "../../util/invariant";
import {Fetch} from "./fetch/Fetch";

const RLS = getRLS<{
  proxyDepth: number;
}>();

export type RouteResolution = {
  kind: 'not-found';
} | {
  kind: 'error';
  cause: unknown;
} | {
  kind: 'response';
  routeName: string;
  statusCode: number;
  handler: AnyStandardizedHandler;
  redirectLocation?: string;
};

export type GetRouteHandler = (routeName: string) => MaybePromise<RouteHandlerDefinition<RouteHandlerType, any, any> | null>;

export class Resolver {
  private router: Router;

  constructor(private routes: RoutesMap, private getRouteHandler: GetRouteHandler, private globalMiddleware: MiddlewareDefinition[]) {
    this.router = createRouter(routes);
  }

  async resolveRoute(req: Request): Promise<RouteResolution> {
    const url = new URL(req.url);
    const route = this.router.matchRoute(url.pathname, req.method);
    if (!route) {
      return { kind: 'not-found' };
    }
    const versoRequest = new VersoRequest(req);
    RLS().proxyDepth = 1;
    return await this.resolveFromRouteMatch(route, versoRequest);
  }

  private async resolveFromRouteMatch(route: RouteMatch, versoRequest: VersoRequest): Promise<RouteResolution> {
    const { routeName } = route;
    const handler = await this.getRouteHandler(routeName);
    if (!handler) {
      // we don't expect this to happen. this would be a bug in verso.
      const cause = new Error(`[verso] no handler for route ${routeName}`);
      return { kind: 'error', cause };
    }

    // we're about to run app code for the first time. prevent calling fetch()
    // within handler or middleware init, or in the add/set config hooks. it is
    // safe to call only when we get to getRouteDirective, because a middleware
    // might want to reject the request before the rest of the chain sees it.
    // NOTE: Fetch locks on init, but we re-lock here for clarity, and because
    // of the proxy case.
    Fetch.lock();
    const chain = createHandlerChain(handler, versoRequest, route, this.globalMiddleware);
    Fetch.unlock();

    let directive: RouteDirective;
    try {
      directive = await chain.getRouteDirective();
    } catch (cause) {
      return { kind: 'error', cause };
    }
    switch (directive.kind) {
      case 'ok':
        return {
          kind: 'response',
          routeName: route.routeName,
          statusCode: 200,
          handler: chain,
        }
      case 'redirect': {
        const { code, location } = directive;
        return {
          kind: 'response',
          routeName: route.routeName,
          statusCode: code,
          handler: chain,
          redirectLocation: location,
        };
      }
      case 'status': {
        const { code } = directive;
        if (isRedirectStatus(code)) {
          const cause = new Error(`[verso] status directive used redirect code ${code}; use { kind: 'redirect', location } instead.`);
          return {
            kind: 'error',
            cause,
          };
        }
        return {
          kind: 'response',
          routeName: route.routeName,
          statusCode: code,
          handler: chain,
        };
      }
      case 'proxy': {
        if (RLS().proxyDepth > MAX_RECURSIVE_DEPTH) {
          const cause = new Error('[verso] max proxy depth exceeded!');
          return { kind: 'error', cause };
        }
        RLS().proxyDepth++;
        const { routeName: proxiedRouteName, routeParams: proxiedRouteParams } = directive;
        if (proxiedRouteName === routeName) {
          const cause = new Error(`[verso] a route cannot proxy itself! '${proxiedRouteName}'`);
          return { kind: 'error', cause };
        }
        const proxiedRouteConfig = this.routes[proxiedRouteName];
        if (!proxiedRouteConfig) {
          const cause = new Error(`[verso] proxy route does not exist! '${proxiedRouteName}'`);
          return { kind: 'error', cause };
        }
        const { method } = versoRequest; // reuse original method
        if (!routeAcceptsMethod(proxiedRouteConfig, method)) {
          const cause = new Error(`[verso] proxied route '${proxiedRouteName}' does not handle HTTP method '${method}'`);
          return { kind: 'error', cause };
        }
        const proxiedRoute: RouteMatch = {
          routeName: proxiedRouteName,
          params: proxiedRouteParams ?? {},
          method,
          handler: proxiedRouteConfig.handler,
        };
        return await this.resolveFromRouteMatch(proxiedRoute, versoRequest);
      }
      default:
        exhaustive(directive);
    }
  }
}
