import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['shared/**/*.test.ts', 'services/**/test/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
  },
});
