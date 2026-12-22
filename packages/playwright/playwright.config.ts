import { defineConfig } from '@playwright/test';

// No webServer: the tests serve a fake app page with page.route.
export default defineConfig({
  testDir: './src/tests',
  timeout: 10_000,
  retries: 0,
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
});
