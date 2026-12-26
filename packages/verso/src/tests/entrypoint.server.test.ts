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
    expect(entry).toContain(`import { default as resolvedInterceptors } from ${JSON.stringify(resolvedPath)};`);
    expect(entry).not.toContain('const resolvedInterceptors = [];');
  });

  test('uses an empty list when interceptors is not set', () => {
    const entry = serverEntry({allowedHosts: ['app.example.com']});

    expect(entry).toContain('const resolvedInterceptors = [];');
    expect(entry).not.toContain('import { default as resolvedInterceptors }');
  });

  test('keeps interceptors out of the serialized settings', () => {
    const entry = serverEntry({allowedHosts: ['app.example.com'], interceptors: './src/interceptors'});

    expect(entrySettings(entry)).not.toHaveProperty('interceptors');
    expect(entrySettings(entry)).toHaveProperty('allowedHosts', ['app.example.com']);
  });
});
