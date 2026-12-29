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

export type RouteConfig = {
  path: string;
  handler: string;
  method?: string | string[];
};

export function defineConfig(config: VersoConfig): VersoConfig {
  return config;
}

export function resolveConfig(config: VersoConfig): ResolvedVersoConfig {
  return {
    server: resolveServerConfig(config.server),
    client: resolveClientConfig(config.client),
    middlewarePath: config.middleware ?? null,
    routes: config.routes,
  };
}

export { type ClientSettings };
export { type ServerSettings, type FetchOrigin };
