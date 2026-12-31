import { defineConfig, devices } from '@playwright/test';

/**
 * Drives the page for phones, which does everything by itself: `npm run
 * build:web && npm run test:web`. See tests/web/phone.ts.
 */

// Where no language is set, as in many containers, Chromium cannot open a file with a letter like ı in its name.
process.env.LC_ALL ??= 'C.UTF-8';

const isCI = Boolean(process.env.CI);
/** Only on a Mac does Safari's engine read and write videos. */
const hasSafari = process.platform === 'darwin' && (isCI || Boolean(process.env.E2E_WEBKIT));

export default defineConfig({
  testDir: 'tests/web',
  outputDir: 'test-results/web',
  globalSetup: './tests/web/check-build.ts',
  workers: 2,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  forbidOnly: isCI,
  retries: 0,
  reporter: isCI ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    locale: 'tr-TR',
    timezoneId: 'Europe/Istanbul',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [hasSafari ? { name: 'safari', use: devices['iPhone 13'] } : { name: 'chromium', use: { ...devices['iPhone 13'], browserName: 'chromium' } }],
});
