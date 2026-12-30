import {runWithServerRLS} from "../common/RequestLocalStorage";
import type {ServerSettings} from "../config";
import type {Resolver} from "../common/resolver";
import {resolvePublicRequest} from "./resolvePublicRequest";
import {crossOriginProtection} from "./crossOriginProtection";
import {serveResponse} from "./serveResponse";
import {handleFailsafeTimeouts} from "./failsafe";
import type {ClientManifest, Serve, Server} from "@verso-js/contract";
import type {DeploymentSettings} from "./deployment";
import {compose, type Composable} from "./composable";

type ServerDeps = {
  resolver: Resolver;
  manifest: ClientManifest | null;
  serveInternal: Composable;
  settings: ServerSettings;
  deployment: DeploymentSettings;
  resolvedInterceptors: Composable[];
};

export type ComposeServer = (deps: ServerDeps) => Server;

export const composeServer: ComposeServer = ({
  resolver,
  manifest,
  serveInternal,
  settings,
  deployment,
  resolvedInterceptors,
}) => {
  let serve: Serve;

  // for loopback fetch() requests
  const loopback: Serve = async (req, info) => {
    return await serve(req, info);
  };

  serve = compose(
    [
      // wrap everything in RLS
      setupRLS,
      // make sure we're handling errors with a 500 response
      handleUnexpectedError,
      // then set up the failsafe handlers: user-configurable timeouts for
      // response-start (ttfb) and response-end.
      handleFailsafeTimeouts(settings.failsafe),
      // then set the Request's url property based on headers
      resolvePublicRequest(deployment),
      // then reject cross-origin requests (CSRF). this must come after
      // resolvePublicRequest, because it compares against the public origin
      crossOriginProtection(settings.csrf),
      // then run any user-defined server interceptors
      ...resolvedInterceptors,
      // then handle serving bundles/etc (depends on dev vs prod)
      serveInternal,
      // now we can do the thing we came here to do
      serveResponse({ resolver, manifest, loopback, settings }),
    ],
    fallbackToNotFound,
  );

  return {
    serve,
  };
}

export const setupRLS: Composable = (_ctx, next) => {
  return runWithServerRLS(async () => {
    return await next();
  });
};

export const handleUnexpectedError: Composable = async (_ctx, next) => {
  try {
    return await next();
  } catch (err) {
    console.error("[verso] Unexpected error", err);
    return new Response("Internal Server Error", { status: 500 });
  }
};

export const fallbackToNotFound: Serve = () => Promise.resolve(new Response("Not found", { status: 404 }));
