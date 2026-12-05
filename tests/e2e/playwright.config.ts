import { defineConfig } from '@playwright/test';

const port = process.env.RECAP_E2E_PORT ?? '4176';
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: '.',
  use: { browserName: 'chromium', baseURL },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: `npx vite --config tests/e2e/vite.config.ts --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: new URL('../..', import.meta.url).pathname,
    url: baseURL,
  },
});
