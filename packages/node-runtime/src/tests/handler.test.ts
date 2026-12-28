import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import type { BuildPaths, ClientManifest } from '@verso-js/contract';
import { createVersoNodeHandler } from '../handler';
import type { NodeRequestHandler } from '../util';
import { listen } from './util/listen';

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
// - /bundle/<name>: the result of runtime.loadBundle(<name>)
// - anything else: 'verso'
const SERVER_ENTRY = `
export default (runtime) => ({
  serve: async (req) => {
    const { pathname } = new URL(req.url);
    if (pathname === '/runtime') {
      return Response.json({
        manifest: runtime.manifest,
        env: runtime.getEnv('VERSO_HANDLER_TEST') ?? null,
        allowLoopbackHosts: runtime.allowLoopbackHosts ?? null,
      });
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
  runDir = mkdtempSync(path.join(tmpdir(), 'verso-node-handler-'));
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Got = { status: number; headers: Headers; text: string };

async function get(handler: NodeRequestHandler, pathname: string): Promise<Got> {
  const { url, handled } = await listen(async (req, res) => {
    handler(req, res);
    await once(res, 'close');
  });
  const res = await fetch(new URL(pathname, url));
  const got = { status: res.status, headers: res.headers, text: await res.text() };
  await handled;
  return got;
}

describe('createVersoNodeHandler', () => {
  let handler: NodeRequestHandler;

  beforeAll(async () => {
    handler = await createVersoNodeHandler({ runDir, paths: PATHS });
  });

  test('a static hit is served by sirv with the default cache headers', async () => {
    const got = await get(handler, '/robots.txt');
    expect(got.text).toBe('User-agent: *');
    expect(got.headers.get('Cache-Control')).toBe('public,max-age=86400');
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

  test('loadBundle throws other read errors', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // reading a directory fails with EISDIR, not ENOENT
    expect((await get(handler, '/bundle/subdir')).status).toBe(500);
    expect(errorSpy).toHaveBeenCalledWith('Unexpected error', expect.objectContaining({ code: 'EISDIR' }));
  });

  test('the runtime gets the manifest and process.env', async () => {
    vi.stubEnv('VERSO_HANDLER_TEST', 'from-env');
    const got = JSON.parse((await get(handler, '/runtime')).text);
    expect(got).toEqual({ manifest: MANIFEST, env: 'from-env', allowLoopbackHosts: null });
  });
});

describe('createVersoNodeHandler options', () => {
  test('sirvOpts are merged with the defaults', async () => {
    const handler = await createVersoNodeHandler({ runDir, paths: PATHS, sirvOpts: { maxAge: 60 } });
    const got = await get(handler, '/robots.txt');
    expect(got.headers.get('Cache-Control')).toBe('public,max-age=60');
    expect(got.headers.get('ETag')).toMatch(/^W\/"/);
  });

  test('allowLoopbackHosts is passed to the runtime', async () => {
    const handler = await createVersoNodeHandler({ runDir, paths: PATHS, allowLoopbackHosts: true });
    expect(JSON.parse((await get(handler, '/runtime')).text).allowLoopbackHosts).toBe(true);
  });
});
