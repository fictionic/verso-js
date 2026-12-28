import { afterEach, describe, expect, test, vi } from 'vitest';
import { resolvePublicRequest } from '../core/server/resolvePublicRequest';
import type { ComposableCtx, Next } from '../core/server/composable';
import type { DeploymentSettings } from '../core/server/deployment';

function settings(overrides: Partial<DeploymentSettings> = {}): DeploymentSettings {
  return { allowedHosts: [], allowLoopbackHosts: false, numTrustedProxies: 0, ...overrides };
}

afterEach(() => {
  vi.restoreAllMocks();
});

type RunResult = { request: Request; ip: string | null; response: Response | undefined };

// an accepted request goes to next(), so there is no response.
// a rejected request keeps the original request and ip.
async function run(setts: DeploymentSettings, request: Request, ip: string | null = null): Promise<RunResult> {
  let downstream: { request: Request; ip: string | null } | undefined;
  const next: Next = (overrides) => {
    downstream = {
      request: overrides?.request ?? request,
      ip: overrides?.ip !== undefined ? overrides.ip : ip,
    };
    return Promise.resolve(new Response());
  };
  const ctx: ComposableCtx = { request, url: new URL(request.url), ip };
  const response = await resolvePublicRequest(setts)(ctx, next);
  if (downstream) return { ...downstream, response: undefined };
  return { request, ip, response };
}

// a rejected request keeps its url, so tests that expect the host to be
// accepted must also check that there is no response
async function runAccepted(setts: DeploymentSettings, request: Request): Promise<Request> {
  const result = await run(setts, request);
  expect(result.response).toBeUndefined();
  return result.request;
}

describe('resolvePublicRequest', () => {
  describe('with numTrustedProxies 0', () => {
    test('passes through valid host', async () => {
      const raw = new Request('http://myapp.com/foo?x=1');
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(request.url).toBe('http://myapp.com/foo?x=1');
    });

    test('preserves non-default port', async () => {
      const raw = new Request('http://myapp.com:8080/foo');
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com:8080'] }), raw);
      expect(request.url).toBe('http://myapp.com:8080/foo');
    });

    test('preserves https protocol', async () => {
      const raw = new Request('https://myapp.com/foo');
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(request.url).toBe('https://myapp.com/foo');
    });

    test('preserves method', async () => {
      const raw = new Request('http://myapp.com/foo', { method: 'POST' });
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(request.method).toBe('POST');
    });

    test('preserves Cookie header', async () => {
      const raw = new Request('http://myapp.com/foo', {
        headers: { 'Cookie': 'session=abc' },
      });
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(request.headers.get('cookie')).toBe('session=abc');
    });

    test('preserves path and search', async () => {
      const raw = new Request('http://myapp.com/some/deep/path?a=1&b=2');
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      const url = new URL(request.url);
      expect(url.pathname).toBe('/some/deep/path');
      expect(url.search).toBe('?a=1&b=2');
    });

    test('preserves AbortSignal', async () => {
      const controller = new AbortController();
      const raw = new Request('http://myapp.com/foo', { signal: controller.signal });
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      controller.abort('test');
      expect(request.signal.aborted).toBe(true);
    });

    test('rejects with 421 when host is not in allowedHosts', async () => {
      const raw = new Request('http://evil.com/foo');
      const { response } = await run(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(response?.status).toBe(421);
    });

    test('matches a mixed-case allowedHosts entry case-insensitively', async () => {
      const raw = new Request('http://myapp.com/foo');
      const request = await runAccepted(settings({ allowedHosts: ['MyApp.com'] }), raw);
      expect(request.url).toBe('http://myapp.com/foo');
    });

    test('rejects on host mismatch when only port differs', async () => {
      const raw = new Request('http://myapp.com:8080/foo');
      const { response } = await run(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(response?.status).toBe(421);
    });

    test('ignores X-Forwarded-Host', async () => {
      const raw = new Request('http://myapp.com/foo', {
        headers: { 'X-Forwarded-Host': 'evil.com' },
      });
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(request.url).toBe('http://myapp.com/foo');
    });

    test('ignores X-Forwarded-Proto', async () => {
      const raw = new Request('http://myapp.com/foo', {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      const request = await runAccepted(settings({ allowedHosts: ['myapp.com'] }), raw);
      expect(request.url).toBe('http://myapp.com/foo');
    });

    test('ignores X-Forwarded-For, and keeps the ip of the connection', async () => {
      const raw = new Request('http://myapp.com/foo', {
        headers: { 'X-Forwarded-For': '198.51.100.7' },
      });
      const { ip } = await run(settings({ allowedHosts: ['myapp.com'] }), raw, '10.0.0.5');
      expect(ip).toBe('10.0.0.5');
    });
  });

  describe('client ip with numTrustedProxies', () => {
    const hopsSettings = (hops: number) => settings({ allowedHosts: ['myapp.com'], numTrustedProxies: hops });
    const forwardedFor = (value: string) => new Request('http://myapp.com/foo', {
      headers: { 'X-Forwarded-For': value },
    });

    test('with 1 hop, uses the last entry', async () => {
      const { ip } = await run(hopsSettings(1), forwardedFor('198.51.100.7'), '10.0.0.5');
      expect(ip).toBe('198.51.100.7');
    });

    test('with 2 hops, uses the second entry from the right', async () => {
      const { ip } = await run(hopsSettings(2), forwardedFor('198.51.100.7, 10.0.0.2'), '10.0.0.5');
      expect(ip).toBe('198.51.100.7');
    });

    test('ignores entries that the client added on the left', async () => {
      const { ip } = await run(hopsSettings(1), forwardedFor('203.0.113.66, 198.51.100.7'), '10.0.0.5');
      expect(ip).toBe('198.51.100.7');
    });

    test('trims whitespace from entries', async () => {
      const { ip } = await run(hopsSettings(2), forwardedFor('  198.51.100.7  ,10.0.0.2'), '10.0.0.5');
      expect(ip).toBe('198.51.100.7');
    });

    test('reads repeated X-Forwarded-For lines as one list, in order', async () => {
      const headers = new Headers();
      headers.append('X-Forwarded-For', '198.51.100.7');
      headers.append('X-Forwarded-For', '10.0.0.2');
      const raw = new Request('http://myapp.com/foo', { headers });
      const { ip } = await run(hopsSettings(2), raw, '10.0.0.5');
      expect(ip).toBe('198.51.100.7');
    });

    test('without X-Forwarded-For, keeps the ip of the connection', async () => {
      const raw = new Request('http://myapp.com/foo');
      const { ip } = await run(hopsSettings(1), raw, '10.0.0.5');
      expect(ip).toBe('10.0.0.5');
    });

    test('without X-Forwarded-For, keeps a null ip', async () => {
      const raw = new Request('http://myapp.com/foo');
      const { ip } = await run(hopsSettings(1), raw, null);
      expect(ip).toBeNull();
    });

    test('throws when there are fewer entries than hops', async () => {
      await expect(run(hopsSettings(2), forwardedFor('198.51.100.7'), '10.0.0.5'))
        .rejects.toThrow('numTrustedProxies is 2, but X-Forwarded-For has only 1 entries');
    });

    test('does not read X-Forwarded-For for a host that is not allowed', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const raw = new Request('http://evil.com/foo', {
        headers: { 'X-Forwarded-For': '198.51.100.7' },
      });
      const { response } = await run(hopsSettings(2), raw, '10.0.0.5');
      expect(response?.status).toBe(421);
    });
  });

  describe('with numTrustedProxies 1', () => {
    test('uses X-Forwarded-Host when present', async () => {
      const raw = new Request('http://localhost:3000/foo', {
        headers: { 'X-Forwarded-Host': 'myapp.com' },
      });
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('http://myapp.com/foo');
    });

    test('uses X-Forwarded-Proto when present', async () => {
      const raw = new Request('http://myapp.com/foo', {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('https://myapp.com/foo');
    });

    test('combines X-Forwarded-Host and X-Forwarded-Proto', async () => {
      const raw = new Request('http://localhost:3000/foo?x=1', {
        headers: {
          'X-Forwarded-Host': 'myapp.com',
          'X-Forwarded-Proto': 'https',
        },
      });
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('https://myapp.com/foo?x=1');
    });

    test('uses the first value from a comma-separated X-Forwarded-Host chain', async () => {
      const raw = new Request('http://localhost:3000/foo', {
        headers: { 'X-Forwarded-Host': 'myapp.com, proxy1.local, proxy2.local' },
      });
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('http://myapp.com/foo');
    });

    test('uses the first value from a comma-separated X-Forwarded-Proto chain', async () => {
      const raw = new Request('http://myapp.com/foo', {
        headers: { 'X-Forwarded-Proto': 'https, http' },
      });
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('https://myapp.com/foo');
    });

    test.each(['ftp', 'javascript', 'https:'])('throws when X-Forwarded-Proto is %j', async (proto) => {
      const raw = new Request('http://myapp.com/foo', {
        headers: { 'X-Forwarded-Proto': proto },
      });
      await expect(run(settings({ numTrustedProxies: 1, allowedHosts: ['myapp.com'] }), raw))
        .rejects.toThrow('X-Forwarded-Proto must be http or https');
    });

    test('trims whitespace from comma-separated entries', async () => {
      const raw = new Request('http://localhost:3000/foo', {
        headers: { 'X-Forwarded-Host': '   myapp.com   , proxy1.local' },
      });
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('http://myapp.com/foo');
    });

    test('falls back to incoming Host when X-Forwarded-Host is absent', async () => {
      const raw = new Request('http://myapp.com/foo');
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('http://myapp.com/foo');
    });

    test('falls back to incoming protocol when X-Forwarded-Proto is absent', async () => {
      const raw = new Request('https://myapp.com/foo');
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(request.url).toBe('https://myapp.com/foo');
    });

    test('rejects with 421 when X-Forwarded-Host is not in allowedHosts', async () => {
      const raw = new Request('http://localhost:3000/foo', {
        headers: { 'X-Forwarded-Host': 'evil.com' },
      });
      const { response } = await run(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(response?.status).toBe(421);
    });

    test('matches mixed-case X-Forwarded-Host case-insensitively', async () => {
      const raw = new Request('http://localhost:3000/foo', {
        headers: { 'X-Forwarded-Host': 'MyApp.com' },
      });
      const request = await runAccepted(settings({
        numTrustedProxies: 1,
        allowedHosts: ['myapp.com'],
      }), raw);
      expect(new URL(request.url).host).toBe('myapp.com');
    });
  });

  describe('loopback bypass', () => {
    describe('with allowLoopbackHosts', () => {
      test.each([
        'http://localhost/foo',
        'http://127.0.0.1/foo',
        'http://localhost:5173/foo',
      ])('accepts %s when it is not in allowedHosts', async (url) => {
        const request = await runAccepted(settings({ allowedHosts: ['myapp.com'], allowLoopbackHosts: true }), new Request(url));
        expect(request.url).toBe(url);
      });

      test('still rejects non-loopback hosts', async () => {
        const raw = new Request('http://evil.com/foo');
        const { response } = await run(settings({ allowedHosts: ['myapp.com'], allowLoopbackHosts: true }), raw);
        expect(response?.status).toBe(421);
      });
    });

    describe('without allowLoopbackHosts', () => {
      test.each([
        'http://localhost/foo',
        'http://127.0.0.1/foo',
      ])('rejects %s when it is not in allowedHosts', async (url) => {
        const { response } = await run(settings({ allowedHosts: ['myapp.com'] }), new Request(url));
        expect(response?.status).toBe(421);
      });

      test('accepts localhost when it is in allowedHosts', async () => {
        const raw = new Request('http://localhost/foo');
        const request = await runAccepted(settings({ allowedHosts: ['localhost'] }), raw);
        expect(request.url).toBe('http://localhost/foo');
      });
    });
  });

  // these run when the server is created, so a bad deploy fails at startup
  describe('deployment settings checks', () => {
    test('rejects an empty allowedHosts', () => {
      expect(() => resolvePublicRequest(settings({ allowedHosts: [] })))
        .toThrow('ALLOWED_HOSTS must be provided');
    });

    test('accepts an empty allowedHosts with allowLoopbackHosts', () => {
      expect(() => resolvePublicRequest(settings({ allowedHosts: [], allowLoopbackHosts: true }))).not.toThrow();
    });

    test.each([0, 1, 3])('accepts numTrustedProxies %d', (numTrustedProxies) => {
      expect(() => resolvePublicRequest(settings({ allowedHosts: ['myapp.com'], numTrustedProxies }))).not.toThrow();
    });

    test.each([-1, 1.5, Number.NaN])('rejects numTrustedProxies %d', (numTrustedProxies) => {
      expect(() => resolvePublicRequest(settings({ allowedHosts: ['myapp.com'], numTrustedProxies })))
        .toThrow('NUM_TRUSTED_PROXIES, if provided, must be an integer of 0 or more');
    });
  });
});
