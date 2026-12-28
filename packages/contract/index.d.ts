// @verso-js/contract
//
// The build/runtime contract that adapter and runtime packages program against.
// A pure types package: hand-authored declarations, no build step, no runtime
// code. verso, the runtime packages (e.g. node-runtime), and the adapter
// packages (e.g. adapter-node) all depend on it, which is what keeps their
// dependency graph acyclic. verso re-exports these types from its own modules,
// so its internal call sites are unchanged.

// --- server runtime contract ----------------------------------------------

/** A web-standard request handler: the boundary every runtime adapter bridges to. */
export type Serve = (request: Request, info: RequestInfo) => Promise<Response>;
export type RequestInfo = {
  ip: string | null;
};

/**
 * An object representing a server. For now it's mostly redundant with Serve,
 * but it's more readable to pass around a 'server' object than a 'serve' function.
 * And eventually this might have more stuff in it, maybe?
 */
export interface Server {
  serve: Serve;
}

/**
 * Settings that are relevant to a deployed Verso server at runtime.
 */
export type DeploymentSettings = {
  /**
   * Hosts permitted to reach the server. Requests whose Host header (or
   * X-Forwarded-Host, when `numTrustedProxies` is more than 0) does not match
   * an entry here are rejected with a 421 Misdirected Request.
   *
   * Matching is case-insensitive and includes the port if present in the
   * header. Entries beginning with `*` match any host ending with the
   * remainder of the string (e.g. `*.example.com` matches `app.example.com`
   * and `foo.bar.example.com`).
   *
   * Must not be empty, unless `allowLoopbackHosts` is true.
   */
  allowedHosts: string[];
  /**
   * If true, `localhost` and `127.0.0.1` (with any port) are always allowed,
   * and `allowedHosts` can be empty.
   *
   * Just a convenience for dev/preview mode.
   */
  allowLoopbackHosts: boolean;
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
   * Must be an integer of 0 or more.
   */
  numTrustedProxies: number;
};

/** Everything the built server entry needs from its host to come alive. */
export type ServerRuntime = {
  manifest: ClientManifest;
  loadBundle: (bundleBasename: string) => Promise<Uint8Array | null>;
  deployment: DeploymentSettings;
};

/** Default export of the built server entry; turns a runtime into a server. */
export type ServerFactory = (runtime: ServerRuntime) => Server;

// --- client manifest --------------------------------------------------------

export type ClientManifest = {
  global: RouteAssets;
  routes: {
    [routeName: string]: RouteAssets;
  };
};

export type RouteAssets = {
  scripts: string[];
  stylesheets: string[];
};

// --- build-time adapter contract --------------------------------------------

export type BuildAdapter = {
  name: string;
  adapt: (b: BuildContext) => Promise<void>;
};

export type BuildContext = {
  paths: BuildPaths;
  writeEntry: (contents: string) => Promise<void>;
};

export type BuildPaths = {
  serverEntryBasename: string;
  clientManifestBasename: string;
  clientBundleDirBasename: string;
  staticDirBasename: string;
};
