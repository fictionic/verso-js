import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // the code under test bridges node:http, so it must run in real Node
    environment: 'node',
    include: ['src/tests/**/*.test.ts'],
  },
});
