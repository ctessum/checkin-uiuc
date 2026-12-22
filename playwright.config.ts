import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // The tests share one server and database, so each uses an exam of its own.
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://localhost:3100', channel: 'chrome', trace: 'retain-on-failure' },
  webServer: { command: 'npm run build && tsx e2e/server.ts', url: 'http://localhost:3100/api/health', reuseExistingServer: false },
});
