import type {ClientManifest, Serve} from "@verso-js/contract";
import {ServerCookies} from "./ServerCookies";
import {Fetch} from "../common/fetch/Fetch";
import type {ServerSettings} from "../config";
import type {Resolver} from "../common/resolver";
import {dispatchHandler} from "./dispatchHandler";
import {getServerStash} from "./stash";
import {initAbort} from "../common/abort";
import {exhaustive} from "../../util/invariant";
import type {Composable} from "./composable";
import {statusForbidsBody} from "../common/httpStatusUtil";

type Opts = {
  resolver: Resolver,
  manifest: ClientManifest | null, // null in dev
  loopback: Serve,
  settings: ServerSettings
};

export function serveResponse({
  resolver,
  manifest,
  loopback,
  settings,
}: Opts): Composable {
  return async ({ request: req, ip }, next) => {
    initAbort(req.signal);

    getServerStash().request = req;
    getServerStash().manifest = manifest;
    getServerStash().headersLocked = false;

    Fetch.serverInit(req, loopback, ip, settings);

    const headers = new Headers();
    function concatHeaders(newHeaders: Headers) {
      newHeaders.forEach((value, name) => {
        headers.append(name, value);
      });
    }

    const cookies = new ServerCookies(req);

    const resolution = await resolver.resolveRoute(req);

    switch (resolution.kind) {
      case 'not-found':
        return next(); // passthrough to fallback 404 handler
      case 'error':
        throw new Error('[verso] Error during route resolution', { cause: resolution.cause });
      case 'response':
        break;
      default:
        exhaustive(resolution);
    }

    const {
      statusCode,
      routeName,
      handler,
      redirectLocation,
    } = resolution;

    getServerStash().routeName = routeName;

    const cookieHeaders = cookies.getResponseSetCookieHeaders();
    concatHeaders(cookieHeaders);

    const handlerHeaders = handler.getHeaders();
    concatHeaders(handlerHeaders);

    // response headers are locked in. any userland attempts to update them
    // (either with cookies.ts or indirectly with a properly configured fetch)
    // will fail loudly.
    getServerStash().headersLocked = true;

    if (redirectLocation) {
      if (headers.has('Location')) {
        console.warn(`[verso] Replacing manually-added 'Location' header for redirect`);
      }
      headers.set('Location', redirectLocation);
      // HTTP allows sending a response body with certain redirect statuses, but
      // we don't support it, because why would you want to do that?
      return new Response(null, {
        status: statusCode,
        headers,
      });
    }

    if (statusForbidsBody(statusCode)) {
      return new Response(null, {
        status: statusCode,
        headers,
      });
    }

    const { contentType, body } = await dispatchHandler(handler);
    headers.append('Content-Type', contentType);
    return new Response(body, {
      status: statusCode,
      headers,
    });
  }
}
