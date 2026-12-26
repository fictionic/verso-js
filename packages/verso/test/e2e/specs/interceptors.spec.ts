import { test, expect } from '../helpers/fixtures';

test('an interceptor changes the response from downstream @smoke', async ({ request }) => {
  const res = await request.get('/');

  expect(res.status()).toBe(200);
  expect(await res.text()).toBe('ok');
  expect(res.headers()['x-fixture-interceptor']).toBe('yes');
});

test('an interceptor can respond in place of the route @smoke', async ({ request }) => {
  const res = await request.get('/intercepted');

  expect(res.status()).toBe(200);
  expect(await res.text()).toBe('intercepted');
  // the response did not pass through the interceptor after it
  expect(res.headers()['x-fixture-interceptor']).toBeUndefined();
});
