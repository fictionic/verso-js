import { describe, expect, test } from 'vitest';
import type { ClientManifest, ServerRuntime } from '@verso-js/contract';
import { createServerFactory } from '../build/createServerFactory';
import { CLIENT_BUNDLE_URL_PREFIX } from '../build/paths';
import { fillServerSettings } from '../core/config';

const HOST = 'app.example.com';

const EMPTY_MANIFEST: ClientManifest = {
  global: { scripts: [], stylesheets: [] },
  routes: {},
};

const BUNDLES = new Set([
  'entry-abc.js',
  'assets/base-abc.css',
  'assets/logo-abc.svg',
  'assets/data-abc.unknownext',
]);

const runtime: ServerRuntime = {
  manifest: EMPTY_MANIFEST,
  loadBundle: async (basename) => BUNDLES.has(basename) ? new TextEncoder().encode(basename) : null,
};

const server = createServerFactory({
  routes: {},
  middleware: [],
  routeHandlers: {},
  settings: fillServerSettings({ allowedHosts: [HOST] }),
})(runtime);

function getBundle(basename: string): Promise<Response> {
  return server.serve(new Request(`https://${HOST}${CLIENT_BUNDLE_URL_PREFIX}${basename}`), { ip: null });
}

describe('bundle serving', () => {
  test.each([
    ['entry-abc.js', 'text/javascript'],
    ['assets/base-abc.css', 'text/css'],
    ['assets/logo-abc.svg', 'image/svg+xml'],
    ['assets/data-abc.unknownext', 'application/octet-stream'],
  ])('%s is served as %s', async (basename, contentType) => {
    const res = await getBundle(basename);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(contentType);
    expect(await res.text()).toBe(basename);
  });

  test('a bundle that loadBundle does not find is a 404', async () => {
    const res = await getBundle('missing-abc.js');
    expect(res.status).toBe(404);
  });
});
