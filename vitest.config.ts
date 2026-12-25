import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // The layout property tests take seconds when the machine is busy with something else.
    testTimeout: 20_000,
  },
});
