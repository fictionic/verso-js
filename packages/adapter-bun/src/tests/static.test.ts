import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createStaticFileServer, type StaticFileServer } from '../static';

let tmpDir: string;
let staticDir: string;

beforeAll(() => {
  tmpDir = mkdtempSync(path.join(tmpdir(), 'verso-adapter-bun-'));
  staticDir = path.join(tmpDir, 'static');
  mkdirSync(path.join(staticDir, '.well-known'), { recursive: true });
  writeFileSync(path.join(staticDir, 'app.js'), 'console.log(1)');
  writeFileSync(path.join(staticDir, '.well-known', 'security.txt'), 'Contact: mailto:security@example.com');
  writeFileSync(path.join(staticDir, '.env'), 'SECRET=1');
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

function get(pathname: string, init?: RequestInit): Request {
  return new Request(`http://app.example.com${pathname}`, init);
}

describe('createStaticFileServer', () => {
  let server: StaticFileServer;

  beforeAll(() => {
    server = createStaticFileServer(staticDir, {});
  });

  test('serves a file in the static dir', async () => {
    expect(await server.tryServeStatic(get('/app.js'))?.text()).toBe('console.log(1)');
  });

  test('serves a file in /.well-known/', async () => {
    expect(await server.tryServeStatic(get('/.well-known/security.txt'))?.text()).toBe('Contact: mailto:security@example.com');
  });

  test('does not serve other dotfiles', () => {
    expect(server.tryServeStatic(get('/.env'))).toBeNull();
  });

  test('a path with bad percent-encoding falls through', () => {
    expect(server.tryServeStatic(get('/foo%'))).toBeNull();
  });

  // the build always writes the static dir, so a missing one is a broken build
  test('a missing static dir throws', () => {
    expect(() => createStaticFileServer(path.join(tmpDir, 'missing'), {})).toThrow('ENOENT');
  });

  test('sets Content-Type from the file extension', () => {
    expect(server.tryServeStatic(get('/app.js'))?.headers.get('Content-Type')).toStartWith('text/javascript');
  });

  test('serves HEAD', () => {
    expect(server.tryServeStatic(get('/app.js', { method: 'HEAD' }))?.status).toBe(200);
  });

  test('a POST falls through', () => {
    expect(server.tryServeStatic(get('/app.js', { method: 'POST' }))).toBeNull();
  });
});

describe('createStaticFileServer etags', () => {
  test('with etag, sends an ETag, and a matching If-None-Match gives a 304', () => {
    const server = createStaticFileServer(staticDir, { etag: true });
    const etag = server.tryServeStatic(get('/app.js'))!.headers.get('ETag')!;
    expect(etag).toStartWith('W/"');
    const res = server.tryServeStatic(get('/app.js', { headers: { 'If-None-Match': etag } }))!;
    expect(res.status).toBe(304);
    expect(res.body).toBeNull();
  });

  test('with etag, an If-None-Match that does not match gives a 200', () => {
    const server = createStaticFileServer(staticDir, { etag: true });
    const res = server.tryServeStatic(get('/app.js', { headers: { 'If-None-Match': 'W/"other"' } }))!;
    expect(res.status).toBe(200);
  });

  test('without etag, sends no ETag, and ignores If-None-Match', () => {
    const etag = createStaticFileServer(staticDir, { etag: true }).tryServeStatic(get('/app.js'))!.headers.get('ETag')!;
    const server = createStaticFileServer(staticDir, {});
    const res = server.tryServeStatic(get('/app.js', { headers: { 'If-None-Match': etag } }))!;
    expect(res.status).toBe(200);
    expect(res.headers.get('ETag')).toBeNull();
  });
});

describe('createStaticFileServer Cache-Control', () => {
  test.each([
    [{}, null],
    [{ maxAge: 3600 }, 'public, max-age=3600'],
    [{ maxAge: 3600, immutable: true }, 'public, max-age=3600, immutable'],
    [{ maxAge: 0 }, 'public, max-age=0, must-revalidate'],
    [{ maxAge: 0, immutable: true }, 'public, max-age=0, must-revalidate'],
  ])('%o gives %p', (cacheOpts, expected) => {
    const res = createStaticFileServer(staticDir, cacheOpts).tryServeStatic(get('/app.js'))!;
    expect(res.headers.get('Cache-Control')).toBe(expected);
  });
});
