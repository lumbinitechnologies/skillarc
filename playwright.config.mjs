import { defineConfig } from '@playwright/test';
const server = {
  command: 'next start -H 127.0.0.1 -p 38521',
  url: 'http://127.0.0.1:38521/auth/login',
  reuseExistingServer: false,
  stderr: 'ignore',
  stdout: 'ignore',
  timeout: 120000,
};
export default defineConfig({
  webServer: [
    {
      ...server,
      command: 'node e2e/mail-server.mjs',
      url: 'http://127.0.0.1:38524/health',
    },
    server,
    {
      ...server,
      command: 'next start -H 127.0.0.1 -p 38523',
      url: 'http://127.0.0.1:38523/',
      env: { SKILLARC_PRELAUNCH: 'true' },
    },
  ],
  testDir: './e2e',
  timeout: 120000,
  expect: { timeout: 15000 },
  workers: 1,
  retries: 0,
  use: {
    baseURL: 'http://127.0.0.1:38521',
    timezoneId: 'Asia/Kolkata',
    actionTimeout: 30000,
    trace: 'off',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
  },
  reporter: [
    ['list'],
    ['json', { outputFile: 'test-results/results.json' }],
    ['html', { open: 'never' }],
  ],
});
