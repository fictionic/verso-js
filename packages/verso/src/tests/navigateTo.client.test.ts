import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ClientController } from '../core/client/controller';

const { navigate } = vi.hoisted(() => ({
  navigate: vi.fn<ClientController['navigate']>(),
}));

// navigateTo imports the controller dynamically; vi.mock covers that import too
vi.mock('../core/client/controller', () => ({
  getClientController: (): Pick<ClientController, 'navigate'> => ({ navigate }),
}));

import { navigateTo } from '../userland/util/navigateTo';

afterEach(() => {
  navigate.mockReset();
});

describe('navigateTo', () => {
  test('a same-origin url is passed to the controller as a PUSH navigation', async () => {
    await navigateTo('/about', { reuseDom: true });
    expect(navigate).toHaveBeenCalledWith('/about', 'PUSH', { reuseDom: true });
  });

  test.each([
    'https://other.example.com/about',
    '//other.example.com/about',
  ])('a cross-origin url (%s) rejects and does not navigate', async (url) => {
    await expect(navigateTo(url)).rejects.toThrow('cross-origin');
    expect(navigate).not.toHaveBeenCalled();
  });
});
