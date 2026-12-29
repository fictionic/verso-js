import {describe, test, expect} from 'vitest';
import {resolveServerConfig, fillServerSettings} from '../core/config/server';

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
