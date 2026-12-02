import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30000,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL || 'https://plant-it-downtime.vercel.app',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  }
});
