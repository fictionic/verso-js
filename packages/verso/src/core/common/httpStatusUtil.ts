const REDIRECT_STATUSES = [301, 302, 303, 307, 308] as const;
export type RedirectStatusCode = typeof REDIRECT_STATUSES[number];

export function isRedirectStatus(code: number): code is RedirectStatusCode {
  return (REDIRECT_STATUSES as readonly number[]).includes(code);
}

// statuses that must not carry a message body per HTTP (RFC 9110)
export function statusForbidsBody(code: number): boolean {
  return (code >= 100 && code < 200) || code === 204 || code === 205 || code === 304;
}
