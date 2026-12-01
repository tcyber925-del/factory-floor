import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/api/**/*.test.ts', 'tests/cli/**/*.test.ts'],
    include: ['tests/unit/**/*.test.ts', 'tests/api/**/*.test.ts', 'tests/sdk/**/*.test.ts'],
    restoreMocks: true,
    fileParallelism: false,
  },
});
