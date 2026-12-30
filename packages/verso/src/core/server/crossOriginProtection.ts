import {match} from "path-to-regexp";
import {ensureArray} from "../../util/array";
import type {CsrfSettings} from "../config/server";
import type {Composable} from "./composable";

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

// tokenless CSRF protection with Fetch Metadata, in the model of Go's
// CrossOriginProtection. it must run after resolvePublicRequest, because it
// compares the Origin header against the public origin.
export function crossOriginProtection(settings: CsrfSettings): Composable {
  const { trustedOrigins } = settings;
  for (const origin of trustedOrigins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
      throw new Error(`[verso] csrf.trustedOrigins entries must be an origin with no path, like 'https://example.com', not '${origin}'`);
    }
  }

  const bypasses = settings.insecureBypassPatterns.map(({ path, method }) => {
    let matchFn;
    try {
      matchFn = match(path);
    } catch (err) {
      throw new Error(`[verso] csrf.insecureBypassPatterns path '${path}' is not valid`, { cause: err });
    }
    const methods = method === undefined ? null : ensureArray(method).map((m) => m.toUpperCase());
    return { matchFn, methods };
  });

  const isBypassed = (method: string, pathname: string) => bypasses.some(({ matchFn, methods }) => {
    return (methods === null || methods.includes(method)) && matchFn(pathname) !== false;
  });

  return ({ request, url }, next) => {
    // Request does not uppercase all methods (PATCH, for example)
    const method = request.method.toUpperCase();
    if (SAFE_METHODS.includes(method) || isBypassed(method, url.pathname)) {
      return next();
    }

    const fetchSite = request.headers.get('sec-fetch-site');
    if (fetchSite === 'same-origin' || fetchSite === 'none') {
      return next();
    }

    const origin = request.headers.get('origin');
    if (origin !== null && trustedOrigins.includes(origin)) {
      return next();
    }

    // with no Sec-Fetch-Site (an old browser, or not a browser), use Origin.
    // with neither header, the request is not from a browser.
    if (fetchSite === null && (origin === null || origin === url.origin)) {
      return next();
    }

    console.error(`[verso] Rejected cross-origin ${method} ${url.pathname} from origin ${origin}. See the csrf.trustedOrigins and csrf.insecureBypassPatterns settings.`);
    return new Response('Forbidden', { status: 403 });
  };
}
