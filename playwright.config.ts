import { defineConfig, devices } from '@playwright/test';

/**
 * Drives the built app in real browsers: `npm run build && npm run test:e2e`.
 * Every worker starts an app of its own, see tests/e2e/app.ts.
 */

// Where no language is set, as in many containers, Chromium cannot write a letter like ı into a file name.
process.env.LC_ALL ??= 'C.UTF-8';

const isCI = Boolean(process.env.CI);
/** Safari's engine needs `npx playwright install webkit`, so it only runs where somebody asks for it. */
const hasWebKit = isCI || Boolean(process.env.E2E_WEBKIT);
/** Playwright can move a finger in Chromium only. */
const ONLY_CHROMIUM = /@chromium/;

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  globalSetup: './tests/e2e/check-build.ts',
  // Rendering a video keeps several cores busy.
  workers: 2,
  timeout: 150_000,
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
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    // The size and the touches of an iPhone, in Chromium.
    { name: 'phone', use: { ...devices['iPhone 13'], browserName: 'chromium' }, grep: /@phone/ },
    ...(hasWebKit
      ? [
          { name: 'safari', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } }, grepInvert: ONLY_CHROMIUM },
          { name: 'iphone', use: devices['iPhone 13'], grep: /@phone/, grepInvert: ONLY_CHROMIUM },
        ]
      : []),
  ],
});
