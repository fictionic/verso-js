export interface VersoConfig {
  server?: Partial<ServerSettings> & Partial<{
    // this is only used at build-time; keep it out of runtime state
    interceptors: string;
  }>;
  client?: Partial<ClientSettings>;
  middleware?: string;
  routes: RoutesMap;
}

export type FetchOrigin = 'request-host' | 'loopback';

// note that these are currently serialized into the server entrypoint.
// non-serializable values cannot be added
export type ServerSettings = {
  /**
   * Hosts permitted to reach the server. Requests whose Host header (or
   * X-Forwarded-Host, when `numTrustedProxies` is more than 0) does not match an
   * entry here are rejected with a 421 Misdirected Request.
   *
   * Matching is case-insensitive and includes the port if present in the
   * header. Entries beginning with `*` match any host ending with the
   * remainder of the string (e.g. `*.example.com` matches `app.example.com`
   * and `foo.bar.example.com`).
   *
   * In dev and preview modes, `localhost` and `127.0.0.1` (with any port) are
   * always allowed regardless of this list.
   *
   * Required. Must not be empty.
   */
  allowedHosts: string[];
  /**
   * The number of trusted reverse proxies in front of the server. Affects only
   * how the incoming HTTP request is presented to route handlers and server
   * interceptors.
   *
   * When greater than 0:
   * - The request's URL (as presented in `ctx.getRequest()` in route handlers /
   *   middleware and `ctx.request` in server interceptors) will have its
   *   hostname and port set by the X-Forwarded-Host and X-Forwarded-Proto
   *   headers, respectively, instead of the Host header.
   * - The request's IP address (as presented in `ctx.ip` in server
   *   interceptors) will be determined by the X-Forwarded-For header, if
   *   present (it will be set as the Nth value from the right).
   *
   * Default: 0.
   */
  numTrustedProxies: number;
  /**
   * How to handle server-side fetch() requests made against relative URLs.
   * - 'request-host':
   *     Use the origin from the Host header of the Verso request.
   *     This guarantees isomorphism between server and client, but
   *     involves going out through the public internet, which can be slow.
   * - 'loopback':
   *     Use the loopback address to talk to the same Verso server.
   *     In fact, with this setting, fetch() won't make an HTTP request at all;
   *     it will simply execute the request against the Verso server within the
   *     same process.
   *     Of course, you should only set this if you know all requests
   *     to relative URLs are actually routed by your Verso server.
   *
   * If neither of these is desireable, configure an interceptor via
   * setFetchInterceptor(), and rewrite relative URLs to absolute URLs as desired.
   *
   * Default: 'request-host'.
   */
  fetchOrigin: FetchOrigin;
  /**
   * Failsafe deadline, in ms, for the server to start streaming the response (TTFB).
   * Timeouts result in an HTTP 500.
   *
   * Default: 20_000 (20 seconds).
   */
  failsafeTtfbDeadlineMs: number;
  /**
   * Failsafe timeout, in ms, for the server to finish streaming the response.
   *
   * If the timeout is hit during render, hydration will be aborted--unrendered
   * Roots will be skipped, and the page will end up in a degraded state.
   *
   * Endpoints that stream a response should handle getRequest().signal themselves,
   * otherwise they will do wasted work--the response will close and they will
   * stream into the ether.
   *
   * Default: 20_000 (20 seconds).
   */
  failsafeResponseDeadlineMs: number;
};

const DEFAULT_SERVER_SETTINGS: ServerSettings = {
  allowedHosts: [], // user must supply a nonempty array themselves
  numTrustedProxies: 0,
  fetchOrigin: 'request-host',
  failsafeTtfbDeadlineMs: 20_000,
  failsafeResponseDeadlineMs: 20_000,
};

// we want `interceptors` in the `server` block but we don't want it in the
// `ServerSettings` type. this type exists to bridge the gap for internal use.
export type ServerConfig = {
  settings: ServerSettings;
  interceptorsPath: string | null;
};

export function fillServerConfig(server?: VersoConfig['server']): ServerConfig {
  const { interceptors, ...settings } = server ?? {};
  return {
    settings: fillServerSettings(settings),
    interceptorsPath: interceptors ?? null,
  };
}

export function fillServerSettings(s?: Partial<ServerSettings>): ServerSettings {
  const settings = Object.assign({}, DEFAULT_SERVER_SETTINGS, s);
  if (settings.allowedHosts.length === 0) {
    throw new Error("[verso] allowedHosts cannot be empty!");
  }
  if (!Number.isInteger(settings.numTrustedProxies) || settings.numTrustedProxies < 0) {
    throw new Error(`[verso] numTrustedProxies must be an integer of 0 or more, not ${settings.numTrustedProxies}`);
  }
  return settings;
};

// similarly, these values are serialized into the client entrypoint.
export type ClientSettings = {
  /**
   * Whether client navigations should reuse existing DOM elements by default
   * (overridable per-navigation via the options passed to naviateTo).
   *
   * Default: false.
   */
  reuseDom: boolean;
};

const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  reuseDom: false,
};

export function fillClientSettings(s?: Partial<ClientSettings>): ClientSettings {
  return Object.assign({}, DEFAULT_CLIENT_SETTINGS, s);
}

export type RouteConfig = {
  path: string;
  handler: string;
  method?: string | string[];
};

export type RoutesMap = {
  [routeName: string]: RouteConfig;
};

export function defineConfig(config: VersoConfig): VersoConfig {
  return config;
}
