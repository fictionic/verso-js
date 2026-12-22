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

function get(pathname: string): Request {
  return new Request(`http://app.example.com${pathname}`);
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
});
