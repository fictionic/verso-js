import path from 'node:path';
import {describe, test, expect} from 'vitest';
import {createEntrypointGenerator} from '../build/entrypoint';
import type {VersoConfig} from '../core/config';

const ROOT = path.resolve('/app');

function serverEntry(server: VersoConfig['server']): string {
  return createEntrypointGenerator(ROOT, {server, routes: {}}).generateServerEntrypoint();
}

// the settings object that the entry passes to createServerFactory
function entrySettings(entry: string): unknown {
  const match = /^const settings = (.*);$/m.exec(entry);
  return JSON.parse(match![1]!);
}

describe('generateServerEntrypoint interceptors', () => {
  test('imports the interceptors module, resolved against the root', () => {
    const entry = serverEntry({allowedHosts: ['app.example.com'], interceptors: './src/interceptors'});

    const resolvedPath = path.resolve(ROOT, './src/interceptors');
    expect(entry).toContain(`import resolvedInterceptors from ${JSON.stringify(resolvedPath)};`);
    expect(entry).not.toContain('const resolvedInterceptors = [];');
  });

  test('uses an empty list when interceptors is not set', () => {
    const entry = serverEntry({allowedHosts: ['app.example.com']});

    expect(entry).toContain('const resolvedInterceptors = [];');
    expect(entry).not.toContain('import resolvedInterceptors ');
  });

  test('keeps interceptors out of the serialized settings', () => {
    const entry = serverEntry({allowedHosts: ['app.example.com'], interceptors: './src/interceptors'});

    expect(entrySettings(entry)).not.toHaveProperty('interceptors');
    expect(entrySettings(entry)).toHaveProperty('allowedHosts', ['app.example.com']);
  });
});

describe('entrypoint middleware', () => {
  const generator = (middleware?: string) =>
    createEntrypointGenerator(ROOT, {server: {allowedHosts: ['app.example.com']}, middleware, routes: {}});

  test.each([
    ['server', (middleware?: string) => generator(middleware).generateServerEntrypoint()],
    ['client', (middleware?: string) => generator(middleware).generateClientEntrypoint()],
  ])('%s entry imports the middleware module, resolved against the root', (_, entry) => {
    const resolvedPath = path.resolve(ROOT, './src/middleware');
    expect(entry('./src/middleware')).toContain(`import middleware from ${JSON.stringify(resolvedPath)};`);
    expect(entry('./src/middleware')).not.toContain('const middleware = [];');
  });

  test.each([
    ['server', () => generator().generateServerEntrypoint()],
    ['client', () => generator().generateClientEntrypoint()],
  ])('%s entry uses an empty list when middleware is not set', (_, entry) => {
    expect(entry()).toContain('const middleware = [];');
    expect(entry()).not.toContain('import middleware ');
  });
});
