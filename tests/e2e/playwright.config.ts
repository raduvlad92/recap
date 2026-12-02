import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:4176' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: 'npx vite --config tests/e2e/vite.config.ts --host 127.0.0.1 --port 4176 --strictPort',
    cwd: new URL('../..', import.meta.url).pathname,
    url: 'http://127.0.0.1:4176',
  },
});
