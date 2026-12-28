import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { BuildPaths, ClientManifest } from '@verso-js/contract';
import { createVersoBunHandler, type BunFetchHandler } from '../runtime';
import type { StaticCacheOptions } from '../static';

const PATHS: BuildPaths = {
  serverEntryBasename: 'server/entry.mjs',
  clientManifestBasename: 'manifest.mjs',
  clientBundleDirBasename: 'client',
  staticDirBasename: 'static',
};

const MANIFEST: ClientManifest = {
  global: { scripts: ['/__verso/bundles/entry-abc.js'], stylesheets: [] },
  routes: {},
};

// a fake built server entry. it answers:
// - /runtime: what it got from the runtime
// - /ip: the ip it got from the handler
// - /bundle/<name>: the result of runtime.loadBundle(<name>)
// - anything else: 'verso'
const SERVER_ENTRY = `
export default (runtime) => ({
  serve: async (req, info) => {
    const { pathname } = new URL(req.url);
    if (pathname === '/runtime') {
      return Response.json({ manifest: runtime.manifest, env: runtime.getEnv('VERSO_HANDLER_TEST') ?? null });
    }
    if (pathname === '/ip') {
      return new Response(String(info.ip));
    }
    if (pathname.startsWith('/bundle/')) {
      const bytes = await runtime.loadBundle(pathname.slice('/bundle/'.length));
      return bytes ? new Response(bytes) : new Response('no bundle', { status: 404 });
    }
    return new Response('verso');
  },
});
`;

let runDir: string;

beforeAll(() => {
  runDir = mkdtempSync(path.join(tmpdir(), 'verso-bun-handler-'));
  mkdirSync(path.join(runDir, 'server'));
  writeFileSync(path.join(runDir, PATHS.serverEntryBasename), SERVER_ENTRY);
  writeFileSync(path.join(runDir, PATHS.clientManifestBasename), `export default ${JSON.stringify(MANIFEST)};`);
  mkdirSync(path.join(runDir, 'client', 'subdir'), { recursive: true });
  writeFileSync(path.join(runDir, 'client', 'entry-abc.js'), 'console.log(1)');
  mkdirSync(path.join(runDir, 'static'));
  writeFileSync(path.join(runDir, 'static', 'robots.txt'), 'User-agent: *');
  writeFileSync(path.join(runDir, 'static', '.env'), 'SECRET=1');
});

afterAll(() => {
  rmSync(runDir, { recursive: true, force: true });
});

type Got = { status: number; headers: Headers; text: string };

// serves one request through a real Bun server, so that requestIP works
async function get(handler: BunFetchHandler, pathname: string): Promise<Got> {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler });
  try {
    const res = await fetch(new URL(pathname, server.url));
    return { status: res.status, headers: res.headers, text: await res.text() };
  } finally {
    await server.stop(true);
  }
}

const CACHE_OPTS: StaticCacheOptions = { maxAge: 86400, etag: true };

describe('createVersoBunHandler', () => {
  let handler: BunFetchHandler;

  beforeAll(async () => {
    handler = await createVersoBunHandler(runDir, PATHS, CACHE_OPTS);
  });

  test('a static hit is served with the cache headers from staticCacheOpts', async () => {
    const got = await get(handler, '/robots.txt');
    expect(got.text).toBe('User-agent: *');
    expect(got.headers.get('Cache-Control')).toBe('public, max-age=86400');
    expect(got.headers.get('ETag')).toMatch(/^W\/"/);
  });

  test('a static miss goes to verso', async () => {
    expect((await get(handler, '/some/page')).text).toBe('verso');
  });

  test('a static dotfile goes to verso', async () => {
    expect((await get(handler, '/.env')).text).toBe('verso');
  });

  test('loadBundle returns the bundle bytes', async () => {
    expect((await get(handler, '/bundle/entry-abc.js')).text).toBe('console.log(1)');
  });

  test('loadBundle returns null for a missing bundle', async () => {
    expect((await get(handler, '/bundle/missing-abc.js')).status).toBe(404);
  });

  // the node handler throws EISDIR here. the bun file loader knows only the
  // files it found at startup, so a directory is a miss.
  test('loadBundle returns null for a directory', async () => {
    expect((await get(handler, '/bundle/subdir')).status).toBe(404);
  });

  test('the runtime gets the manifest and process.env', async () => {
    process.env.VERSO_HANDLER_TEST = 'from-env';
    try {
      const got = JSON.parse((await get(handler, '/runtime')).text);
      expect(got).toEqual({ manifest: MANIFEST, env: 'from-env' });
    } finally {
      delete process.env.VERSO_HANDLER_TEST;
    }
  });

  test('serve gets the client address as the ip', async () => {
    expect((await get(handler, '/ip')).text).toBe('127.0.0.1');
  });
});

describe('createVersoBunHandler options', () => {
  test('staticCacheOpts reach the static file server', async () => {
    const handler = await createVersoBunHandler(runDir, PATHS, { maxAge: 60 });
    const got = await get(handler, '/robots.txt');
    expect(got.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(got.headers.get('ETag')).toBeNull();
  });
});
