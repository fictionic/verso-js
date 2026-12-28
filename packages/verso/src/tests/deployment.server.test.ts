import { describe, expect, test } from 'vitest';
import { readDeploymentSettings } from '../core/server/deployment';

function envOf(vars: Record<string, string>) {
  return (name: string) => vars[name];
}

describe('readDeploymentSettings', () => {
  test('with no variables, there are no hosts and 0 proxies', () => {
    expect(readDeploymentSettings(envOf({})))
      .toEqual({ allowedHosts: [], numTrustedProxies: 0 });
  });

  test('ALLOWED_HOSTS is a comma-separated list', () => {
    expect(readDeploymentSettings(envOf({ ALLOWED_HOSTS: 'app.example.com,*.example.com' })).allowedHosts)
      .toEqual(['app.example.com', '*.example.com']);
  });

  test('ALLOWED_HOSTS entries are trimmed, and empty entries are dropped', () => {
    expect(readDeploymentSettings(envOf({ ALLOWED_HOSTS: ' app.example.com , ,localhost:3000, ' })).allowedHosts)
      .toEqual(['app.example.com', 'localhost:3000']);
  });

  test('NUM_TRUSTED_PROXIES is read as a number', () => {
    expect(readDeploymentSettings(envOf({ NUM_TRUSTED_PROXIES: '2' })).numTrustedProxies).toBe(2);
  });
});
