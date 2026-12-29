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
};

export function fillServerSettings(s?: DeepPartial<ServerSettings>): ServerSettings {
  return fillDefaults(DEFAULT_SERVER_SETTINGS, s);
}
