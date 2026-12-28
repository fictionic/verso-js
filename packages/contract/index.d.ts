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

export type GetEnv = (name: string) => string | undefined;

/** Everything the built server entry needs from its host to come alive. */
export type ServerRuntime = {
  manifest: ClientManifest;
  loadBundle: (bundleBasename: string) => Promise<Uint8Array | null>;
  /**
   * The environment of the deployment. Used for reading DeploymentSettings at
   * startup.
   */
  getEnv: GetEnv;
  /**
   * If true, `localhost` and `127.0.0.1` (with any port) are always allowed
   * as hosts. This exists only for the Vite preview server.
   *
   * Default false.
   */
  allowLoopbackHosts?: boolean;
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
