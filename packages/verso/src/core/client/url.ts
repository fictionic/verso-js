export function normalizeUrlOrigin(url: string | URL): string {
  // strip origin for same-origin resources; keep origin for cross-origin resources
  const urlObj = asURL(url);
  return isSameOrigin(urlObj) ? urlObj.pathname + urlObj.search : urlObj.toString();
}

export function isSameOrigin(url: string | URL): boolean {
  return asURL(url).origin === window.location.origin;
}

export function asURL(url: string | URL): URL {
  if (url instanceof URL) return url;
  return new URL(url, window.document.baseURI);
}

export function stripUrlHash(url: string | URL): string {
  const urlString = url instanceof URL ? url.toString() : url;
  return urlString.split('#')[0]!;
}

