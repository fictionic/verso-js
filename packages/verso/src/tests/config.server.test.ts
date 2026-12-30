import {describe, test, expect} from 'vitest';
import {resolveConfig, type RouteConfig} from '../core/config';
import {resolveServerConfig, fillServerSettings} from '../core/config/server';

describe('resolveConfig route methods', () => {
  // the casts stand in for a JS config, which tsc does not check
  test.each([
    ['a lowercase method', 'post'],
    ['HEAD', 'HEAD'],
    ['OPTIONS', 'OPTIONS'],
    ['a bad method in an array', ['GET', 'TRACE']],
  ])('%s throws', (_name, method) => {
    const routes = {a: {path: '/a', handler: 'A', method: method as RouteConfig['method']}};
    expect(() => resolveConfig({routes})).toThrow(`invalid method`);
  });

  test('valid methods and no method pass', () => {
    const routes = {
      a: {path: '/a', handler: 'A'},
      b: {path: '/b', handler: 'B', method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as RouteConfig['method']},
    };
    expect(() => resolveConfig({routes})).not.toThrow();
  });
});

describe('resolveServerConfig', () => {
  test('keeps interceptors out of the settings', () => {
    const {settings, interceptorsPath} = resolveServerConfig({
      fetchOrigin: 'loopback',
      interceptors: './src/interceptors',
    });

    expect(interceptorsPath).toBe('./src/interceptors');
    expect(settings).not.toHaveProperty('interceptors');
  });

  test('fills the settings the same way as fillServerSettings', () => {
    const {settings} = resolveServerConfig({
      fetchOrigin: 'loopback',
      interceptors: './src/interceptors',
    });

    expect(settings).toEqual(fillServerSettings({fetchOrigin: 'loopback'}));
  });

  test('interceptorsPath is null when interceptors is not set', () => {
    const {interceptorsPath} = resolveServerConfig({fetchOrigin: 'loopback'});

    expect(interceptorsPath).toBeNull();
  });
});
