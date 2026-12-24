import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    // Tests share one database; run files one after another.
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 20000, // creating a dozen users hashes a dozen passwords
  },
});
