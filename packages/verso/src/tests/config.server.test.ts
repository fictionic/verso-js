import {describe, test, expect} from 'vitest';
import {fillServerConfig, fillServerSettings} from '../core/config';

describe('fillServerConfig', () => {
  test('keeps interceptors out of the settings', () => {
    const {settings, interceptorsPath} = fillServerConfig({
      allowedHosts: ['app.example.com'],
      interceptors: './src/interceptors',
    });

    expect(interceptorsPath).toBe('./src/interceptors');
    expect(settings).not.toHaveProperty('interceptors');
  });

  test('fills the settings the same way as fillServerSettings', () => {
    const {settings} = fillServerConfig({
      allowedHosts: ['app.example.com'],
      interceptors: './src/interceptors',
    });

    expect(settings).toEqual(fillServerSettings({allowedHosts: ['app.example.com']}));
  });

  test('interceptorsPath is null when interceptors is not set', () => {
    const {interceptorsPath} = fillServerConfig({allowedHosts: ['app.example.com']});

    expect(interceptorsPath).toBeNull();
  });
});

describe('fillServerSettings numTrustedProxies', () => {
  test('defaults to 0', () => {
    expect(fillServerSettings({allowedHosts: ['app.example.com']}).numTrustedProxies).toBe(0);
  });

  test.each([0, 1, 3])('accepts %d', (hops) => {
    expect(fillServerSettings({allowedHosts: ['app.example.com'], numTrustedProxies: hops}).numTrustedProxies).toBe(hops);
  });

  test.each([-1, 1.5, Number.NaN])('rejects %d', (hops) => {
    expect(() => fillServerSettings({allowedHosts: ['app.example.com'], numTrustedProxies: hops}))
      .toThrow('numTrustedProxies must be an integer of 0 or more');
  });
});
