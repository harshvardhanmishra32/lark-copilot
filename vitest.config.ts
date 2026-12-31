import { defineConfig } from 'vitest/config';

export default defineConfig({
  envDir: '.vite-public-env',
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
