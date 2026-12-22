import { test as base, expect, type Page } from '@playwright/test';
import { versoFixtures, type VersoHandle } from '../fixtures';

const test = base.extend<{ verso: VersoHandle }>({
  verso: versoFixtures.verso,
  page: versoFixtures.page,
});

// A fake of verso's client navigation global. The test controls when each
// wait resolves, and counts the calls.
interface FakeNavigation {
  idleWaits: number;
  nextIdleWaits: number;
  releaseIdle(): void;
  releaseNextIdle(): void;
  install(): void;
}

declare global {
  interface Window {
    fakeNavigation: FakeNavigation;
  }
}

const APP_URL = 'http://verso.test/';

// With `?late`, the page sets window.__versoNavigation only when the test
// calls fakeNavigation.install().
const APP_HTML = `<!doctype html>
<html><body><script>
  let releaseIdle;
  let releaseNextIdle;
  const idle = new Promise((r) => { releaseIdle = r; });
  const nextIdle = new Promise((r) => { releaseNextIdle = r; });
  const fake = {
    idleWaits: 0,
    nextIdleWaits: 0,
    releaseIdle,
    releaseNextIdle,
    install() {
      window.__versoNavigation = {
        waitForIdle: () => { fake.idleWaits++; return idle; },
        waitForNextIdle: () => { fake.nextIdleWaits++; return nextIdle; },
      };
    },
  };
  window.fakeNavigation = fake;
  if (!location.search.includes('late')) fake.install();
</script></body></html>`;

test.beforeEach(async ({ page }) => {
  await page.route(`${APP_URL}**`, (route) => route.fulfill({ contentType: 'text/html', body: APP_HTML }));
});

function track(promise: Promise<unknown>): { settled: boolean } {
  const state = { settled: false };
  const settle = () => {
    state.settled = true;
  };
  promise.then(settle, settle);
  return state;
}

// gives a call that does not wait the time to return
async function expectPending(page: Page, state: { settled: boolean }) {
  await page.waitForTimeout(100);
  expect(state.settled).toBe(false);
}

function counts(page: Page) {
  return page.evaluate(() => ({
    idleWaits: window.fakeNavigation.idleWaits,
    nextIdleWaits: window.fakeNavigation.nextIdleWaits,
  }));
}

test.describe('page.goto', () => {
  test('waits for navigation idle', async ({ page }) => {
    const goto = page.goto(APP_URL);
    const state = track(goto);
    await page.waitForFunction(() => window.fakeNavigation?.idleWaits > 0);
    await expectPending(page, state);
    await page.evaluate(() => window.fakeNavigation.releaseIdle());
    await goto;
  });

  test('with a standard waitUntil, does not wait for navigation idle', async ({ page }) => {
    await page.goto(APP_URL, { waitUntil: 'load' });
    expect(await counts(page)).toEqual({ idleWaits: 0, nextIdleWaits: 0 });
  });

  test('waits for window.__versoNavigation when it is set late', async ({ page }) => {
    const goto = page.goto(`${APP_URL}?late`);
    const state = track(goto);
    await page.waitForFunction(() => !!window.fakeNavigation);
    await expectPending(page, state);
    await page.evaluate(() => {
      window.fakeNavigation.install();
      window.fakeNavigation.releaseIdle();
    });
    await goto;
    expect(await counts(page)).toEqual({ idleWaits: 1, nextIdleWaits: 0 });
  });
});

test.describe('page.waitForLoadState', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(APP_URL, { waitUntil: 'commit' });
  });

  test('with no state, waits for navigation idle', async ({ page }) => {
    const wait = page.waitForLoadState();
    const state = track(wait);
    await page.waitForFunction(() => window.fakeNavigation?.idleWaits > 0);
    await expectPending(page, state);
    await page.evaluate(() => window.fakeNavigation.releaseIdle());
    await wait;
  });

  test('with a standard state, does not wait for navigation idle', async ({ page }) => {
    await page.waitForLoadState('load');
    expect(await counts(page)).toEqual({ idleWaits: 0, nextIdleWaits: 0 });
  });
});

test.describe('verso.expectNavigation', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(APP_URL, { waitUntil: 'load' });
  });

  test('starts the wait when it is called, not when waitForIdle is called', async ({ page, verso }) => {
    await verso.expectNavigation();
    expect(await counts(page)).toEqual({ idleWaits: 0, nextIdleWaits: 1 });
  });

  test('waitForIdle waits for the next idle, not the current one', async ({ page, verso }) => {
    const { waitForIdle } = await verso.expectNavigation();
    const wait = waitForIdle();
    const state = track(wait);
    await page.evaluate(() => window.fakeNavigation.releaseIdle());
    await expectPending(page, state);
    await page.evaluate(() => window.fakeNavigation.releaseNextIdle());
    await wait;
  });
});
