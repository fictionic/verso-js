import {describe, test, expect} from 'vitest';
import {fillServerConfig, fillServerSettings} from '../core/config';

describe('fillServerConfig', () => {
  test('keeps interceptors out of the settings', () => {
    const {settings, interceptorsPath} = fillServerConfig({
      fetchOrigin: 'loopback',
      interceptors: './src/interceptors',
    });

    expect(interceptorsPath).toBe('./src/interceptors');
    expect(settings).not.toHaveProperty('interceptors');
  });

  test('fills the settings the same way as fillServerSettings', () => {
    const {settings} = fillServerConfig({
      fetchOrigin: 'loopback',
      interceptors: './src/interceptors',
    });

    expect(settings).toEqual(fillServerSettings({fetchOrigin: 'loopback'}));
  });

  test('interceptorsPath is null when interceptors is not set', () => {
    const {interceptorsPath} = fillServerConfig({fetchOrigin: 'loopback'});

    expect(interceptorsPath).toBeNull();
  });
});
