import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { crossOriginProtection } from '../core/server/crossOriginProtection';
import type { ComposableCtx, Next } from '../core/server/composable';
import type { CsrfSettings } from '../core/config/server';

const URL_BASE = 'https://app.example.com';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function status(settings: Partial<CsrfSettings>, method: string, path: string, headers: Record<string, string>): Promise<number> {
  const request = new Request(URL_BASE + path, { method, headers });
  const next: Next = () => Promise.resolve(new Response('ok'));
  const ctx: ComposableCtx = { request, url: new URL(request.url), ip: null };
  const protect = crossOriginProtection({ trustedOrigins: [], insecureBypassPatterns: [], ...settings });
  const response = await protect(ctx, next);
  return response.status;
}

const CROSS_SITE = { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' };

describe('crossOriginProtection', () => {
  test('rejects a cross-site POST', async () => {
    expect(await status({}, 'POST', '/x', CROSS_SITE)).toBe(403);
  });

  test('rejects a same-site POST', async () => {
    expect(await status({}, 'POST', '/x', { 'sec-fetch-site': 'same-site', origin: 'https://sub.app.example.com' })).toBe(403);
  });

  test('rejects a cross-site PATCH (which Request does not uppercase)', async () => {
    expect(await status({}, 'patch', '/x', CROSS_SITE)).toBe(403);
  });

  test('passes a same-origin POST', async () => {
    expect(await status({}, 'POST', '/x', { 'sec-fetch-site': 'same-origin', origin: URL_BASE })).toBe(200);
  });

  test('passes a cross-site GET', async () => {
    expect(await status({}, 'GET', '/x', CROSS_SITE)).toBe(200);
  });

  describe('with no Sec-Fetch-Site', () => {
    test('rejects a POST from another origin', async () => {
      expect(await status({}, 'POST', '/x', { origin: 'https://evil.example' })).toBe(403);
    });

    test('rejects a POST from a null origin', async () => {
      expect(await status({}, 'POST', '/x', { origin: 'null' })).toBe(403);
    });

    test('passes a POST from the public origin', async () => {
      expect(await status({}, 'POST', '/x', { origin: URL_BASE })).toBe(200);
    });

    test('passes a POST with no Origin', async () => {
      expect(await status({}, 'POST', '/x', {})).toBe(200);
    });
  });

  test('passes a cross-site POST from a trusted origin', async () => {
    expect(await status({ trustedOrigins: ['https://evil.example'] }, 'POST', '/x', CROSS_SITE)).toBe(200);
  });

  describe('insecureBypassPatterns', () => {
    const insecureBypassPatterns = [{ path: '/auth/:provider/callback', method: 'post' }];

    test('passes a cross-site POST that matches', async () => {
      expect(await status({ insecureBypassPatterns }, 'POST', '/auth/apple/callback', CROSS_SITE)).toBe(200);
    });

    test('rejects a cross-site PUT to a path that matches', async () => {
      expect(await status({ insecureBypassPatterns }, 'PUT', '/auth/apple/callback', CROSS_SITE)).toBe(403);
    });

    test('rejects a cross-site POST to a path that does not match', async () => {
      expect(await status({ insecureBypassPatterns }, 'POST', '/auth/apple', CROSS_SITE)).toBe(403);
    });

    test('with no method, matches all methods', async () => {
      expect(await status({ insecureBypassPatterns: [{ path: '/hook' }] }, 'DELETE', '/hook', CROSS_SITE)).toBe(200);
    });
  });

  test.each(['https://a.example/', 'https://a.example/path', 'a.example', '*', 'null'])('throws at startup for trusted origin %j', (origin) => {
    expect(() => crossOriginProtection({ trustedOrigins: [origin], insecureBypassPatterns: [] })).toThrow('trustedOrigins');
  });

  test('throws at startup for an invalid bypass path', () => {
    expect(() => crossOriginProtection({ trustedOrigins: [], insecureBypassPatterns: [{ path: '/a/:' }] })).toThrow('insecureBypassPatterns');
  });
});
