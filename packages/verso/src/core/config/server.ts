import type {DeepPartial} from "../../util/types";
import {fillDefaults} from "../../util/object";

export type ServerConfig = DeepPartial<ServerSettings & ServerBuildConfig>;

export type ServerSettings = {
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
   *     Note that static content cannot be served by a loopback fetch; it will
   *     404.
   *
   * If neither of these is desireable, configure an interceptor via
   * setFetchInterceptor(), and rewrite relative URLs to absolute URLs as
   * desired.
   *
   * Default: 'request-host'.
   */
  fetchOrigin: FetchOrigin;
  /**
   * Failsafe timeout settings.
   *
   * Default values will be used if omitted.
   */
  failsafe: FailsafeSettings;
  /**
   * Protection against cross-site request forgery (CSRF).
   *
   * Verso rejects an unsafe browser request (POST, PUT, PATCH, DELETE, etc.)
   * with a 403 if its Sec-Fetch-Site header is 'same-site' or 'cross-site', or
   * if its Origin header is not the public origin. Note that a subdomain is a
   * different origin.
   */
  csrf: CsrfSettings;
};

export type FetchOrigin = 'request-host' | 'loopback';

export type FailsafeSettings = {
  /**
   * Failsafe deadline, in ms, for the server to start streaming the response
   * (TTFB). Timeouts result in an HTTP 504.
   *
   * Default: 20_000 (20 seconds).
   */
  responseStartDeadlineMs: number;
  /**
   * Failsafe timeout, in ms, for the server to finish streaming the response.
   *
   * If the timeout is hit during render, hydration will be aborted--unrendered
   * Roots will be skipped, and the page will end up in a degraded state.
   *
   * Endpoints that stream a response should handle getRequest().signal
   * themselves, otherwise they will do wasted work--the response will close and
   * they will stream into the ether.
   *
   * Default: 20_000 (20 seconds).
   */
  responseEndDeadlineMs: number;
};

export type CsrfSettings = {
  /**
   * Origins that can send cross-origin requests with unsafe methods. Each entry
   * must be an exact origin, for example 'https://appleid.apple.com', with no
   * path.
   *
   * Default: [].
   */
  trustedOrigins: string[];
  /**
   * Requests that skip CSRF protection, so that any origin can send
   * them. `path` uses the same syntax as RouteConfig. With no `method`, the
   * entry matches all methods.
   *
   * If you know the origin that sends the request, add it to `trustedOrigins`
   * instead. Use this only for an endpoint that a third party posts to from
   * the browser, when you cannot list the third party's origin:
   * - The browser sends `Origin: null`. This happens when the third party's
   *   page has `Referrer-Policy: no-referrer`, or when the POST comes through
   *   a cross-origin redirect. `trustedOrigins` accepts only origins with a
   *   scheme and host, so it cannot contain 'null'. This is deliberate: any
   *   page can send `Origin: null` from a sandboxed iframe.
   * - The origins are not known in advance; for example, 3-D Secure payment
   *   callbacks, which come from each card issuer, or SAML login with identity
   *   providers that your customers configure.
   *
   * The code that handles these requests must protect itself, for example
   * with the OAuth `state` param or the SAML signature.
   *
   * Default: [].
   */
  insecureBypassPatterns: InsecureBypassPattern[];
};

export type InsecureBypassPattern = {
  path: string;
  method?: string | string[];
};

/**
 * Server configuration that is only relevant at build-time.
 */
export type ServerBuildConfig = {
  interceptors: string;
};

export type ResolvedServerConfig = {
  settings: ServerSettings;
  interceptorsPath: string | null;
};

export function resolveServerConfig(server?: ServerConfig): ResolvedServerConfig {
  const { interceptors, ...settings } = server ?? {};
  return {
    settings: fillServerSettings(settings),
    interceptorsPath: interceptors ?? null,
  };
}

const DEFAULT_SERVER_SETTINGS: ServerSettings = {
  fetchOrigin: 'request-host',
  failsafe: {
    responseStartDeadlineMs: 20_000,
    responseEndDeadlineMs: 20_000,
  },
  csrf: {
    trustedOrigins: [],
    insecureBypassPatterns: [],
  },
};

export function fillServerSettings(s?: DeepPartial<ServerSettings>): ServerSettings {
  return fillDefaults(DEFAULT_SERVER_SETTINGS, s);
}
