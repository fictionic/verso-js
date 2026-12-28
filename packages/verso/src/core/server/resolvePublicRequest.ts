import {validateDeploymentSettings, type DeploymentSettings} from "./deployment";
import type {Composable} from "./composable";

const LOCAL_HOSTS = ['localhost', '127.0.0.1'];

export function resolvePublicRequest(deployment: DeploymentSettings): Composable {
  validateDeploymentSettings(deployment);
  const { allowLoopbackHosts, allowedHosts } = deployment;
  const normalizedAllowedHosts = allowedHosts.map((h) => h.toLowerCase());
  const proxyHops = deployment.numTrustedProxies;
  const trustProxy = proxyHops > 0;
  return ({ request: rawReq, url: rawUrl, ip: rawIp }, next) => {
    // X-Forwarded-Host and X-Forwarded-Proto usually have one value, set by the
    // frontdoor reverse proxy and passed through to the server.
    // (some proxies will append their own host/port to the end, but we don't
    // support this. most other frameworks don't.)
    const forwardedProtocols = rawReq.headers.get('x-forwarded-proto');
    const forwardedHosts = rawReq.headers.get('x-forwarded-host');

    const host = trustProxy && forwardedHosts
      ? forwardedHosts.split(',')[0]!.trim()
      : rawUrl.host; // intentionally using `host` instead of `hostname` (we need the port)

    const normalizedHost = host.toLowerCase();

    if (!hostIsAllowed(normalizedHost, normalizedAllowedHosts)) {
      const isAllowedLoopback = allowLoopbackHosts && LOCAL_HOSTS.includes(normalizedHost.split(':')[0]!);
      if (!isAllowedLoopback) {
        console.error(`[verso] Host not in allowedHosts: ${host}`);
        return misdirectedRequest();
      }
    }

    const protocol = trustProxy && forwardedProtocols
      ? forwardedProtocol(forwardedProtocols)
      : rawUrl.protocol;

    // now get the client's IP address
    const forwardedFor = rawReq.headers.get('x-forwarded-for');
    const ip = trustProxy && forwardedFor !== null
      ? forwardedClientIp(forwardedFor, proxyHops)
      : rawIp;
    // (with no X-Forwarded-For, either the client connected directly, or it's a
    // health check from the innermost reverse proxy, or a loopback fetch.)

    const publicUrl = new URL(rawUrl.pathname + rawUrl.search, `${protocol}//${host}`);
    const resolvedRequest = new Request(publicUrl, rawReq); // passing Request as init copies method/headers/body/signal/duplex
    return next({
      request: resolvedRequest,
      ip,
    });
  };
}

// only http and https are allowed
function forwardedProtocol(forwardedProtocols: string): string {
  const protocol = forwardedProtocols.split(',')[0]!.trim();
  if (protocol !== 'http' && protocol !== 'https') {
    throw new Error(`[verso] X-Forwarded-Proto must be http or https, not '${protocol}'`);
  }
  return protocol + ':';
}

// each proxy adds the address that connected to it to the end of the list,
// and the client can fake the entries on the left. so with N trusted proxies,
// the client ip is the entry N places from the right.
function forwardedClientIp(forwardedFor: string, hops: number): string {
  const entries = forwardedFor.split(',').map((entry) => entry.trim());
  if (hops > entries.length) {
    // the request did not come through the proxies that the setting describes,
    // so no entry is known to come from a trusted proxy
    throw new Error(`[verso] numTrustedProxies is ${hops}, but X-Forwarded-For has only ${entries.length} entries`);
  }
  return entries[entries.length - hops]!;
}

function hostIsAllowed(host: string, allowedHosts: string[]): boolean {
  return allowedHosts.some((allowed) => {
    if (allowed.startsWith('*')) {
      // support globs for subdomains
      return host.endsWith(allowed.slice(1));
    }
    return host === allowed;
  });
}

function misdirectedRequest(): Response {
  return new Response('Misdirected Request', { status: 421 });
}
