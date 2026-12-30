import {ensureArray} from "../../util/array";
import {
  resolveClientConfig,
  type ClientConfig,
  type ClientSettings,
  type ResolvedClientConfig,
} from "./client";
import {
  resolveServerConfig,
  type ResolvedServerConfig,
  type ServerConfig,
  type ServerSettings,
  type FetchOrigin,
} from "./server";

export interface VersoConfig {
  server?: ServerConfig;
  client?: ClientConfig;
  middleware?: string;
  routes: RoutesMap;
}

export type ResolvedVersoConfig = {
  server: ResolvedServerConfig;
  client: ResolvedClientConfig;
  middlewarePath: string | null;
  routes: RoutesMap;
}

export type RoutesMap = {
  [routeName: string]: RouteConfig;
};

/**
 * Only standard methods are supported. Metadata verbs like HEAD are handled
 * internally by Verso.
 */
const ROUTABLE_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type RoutableMethod = typeof ROUTABLE_METHODS[number];

export type RouteConfig = {
  path: string;
  handler: string;
  method?: RoutableMethod | RoutableMethod[];
};

export function defineConfig(config: VersoConfig): VersoConfig {
  return config;
}

export function resolveConfig(config: VersoConfig): ResolvedVersoConfig {
  validateRoutes(config.routes);
  return {
    server: resolveServerConfig(config.server),
    client: resolveClientConfig(config.client),
    middlewarePath: config.middleware ?? null,
    routes: config.routes,
  };
}

function validateRoutes(routes: RoutesMap) {
  // tsc enforces this but let's be extra upfront about it because it'd be
  // confusing to get a 404 at runtime
  for (const routeName in routes) {
    const method = routes[routeName]?.method;
    if (!method) continue;
    for (const m of ensureArray(method)) {
      if (!(ROUTABLE_METHODS as readonly string[]).includes(m)) {
        throw new Error(`[verso] Error in route '${routeName}': invalid method '${m}'; only ${ROUTABLE_METHODS.join(', ')} are allowed`);
      }
    }
  }
}

export { type ClientSettings };
export { type ServerSettings, type FetchOrigin };
