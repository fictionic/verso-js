import {runWithServerRLS} from "../common/RequestLocalStorage";
import type {ServerSettings} from "../config";
import type {Resolver} from "../common/resolver";
import {resolvePublicRequest} from "./resolvePublicRequest";
import {serveResponse} from "./serveResponse";
import {handleFailsafeTimeouts} from "./failsafe";
import type {ClientManifest, Serve, Server} from "@verso-js/contract";
import {compose, type Composable} from "./composable";

type ServerDeps = {
  resolver: Resolver;
  manifest: ClientManifest | null;
  serveInternal: Composable;
  settings: ServerSettings;
  allowLoopbackHosts?: boolean;
  resolvedInterceptors: Composable[];
};

export type ComposeServer = (deps: ServerDeps) => Server;

export const composeServer: ComposeServer = ({
  resolver,
  manifest,
  serveInternal,
  settings,
  allowLoopbackHosts,
  resolvedInterceptors,
}) => {
  let serve: Serve;

  // for loopback fetch() requests
  const loopback: Serve = async (req, info) => {
    return await serve(req, info);
  };

  const run = compose(
    [
      // first make sure we're handling errors with a 500 response
      handleUnexpectedError,
      // then set the Request's url property based on headers
      resolvePublicRequest(settings, allowLoopbackHosts),
      // then run any user-defined server interceptors
      ...resolvedInterceptors,
      // then handle serving bundles/etc (depends on dev vs prod)
      serveInternal,
      // then set up the failsafe handlers: user-configurable timeouts for
      // response-start (ttfb) and response-end.
      // (note that this runs after the bundle/static serving, because we
      // don't want to cut off the output stream of a raw file; we
      // know it's bounded.)
      handleFailsafeTimeouts(settings),
      // now we can do the thing we came here to do
      serveResponse({ resolver, manifest, loopback, settings }),
    ],
    fallbackToNotFound,
  );

  serve = (req, info) => runWithServerRLS(async () => {
    return await run(req, info);
  });

  return {
    serve,
  };
}

export const handleUnexpectedError: Composable = async (_ctx, next) => {
  try {
    return await next();
  } catch (err) {
    console.error("[verso] Unexpected error", err);
    return new Response("Internal Server Error", { status: 500 });
  }
};

export const fallbackToNotFound: Serve = () => Promise.resolve(new Response("Not found", { status: 404 }));
