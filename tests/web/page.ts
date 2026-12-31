import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import { Phone } from './phone.ts';

export { expect };
export * from '../support/page.ts';

/** What is no problem of the page. */
const EXPECTED = [
  // Words that only other browsers than Safari know, and the buttons of its own player.
  /^Viewport argument key "interactive-widget" not recognized/,
  /^Button failed to load, iconName = /,
  // In a page that is being left, Safari lets everything fail that is being read.
  /Cannot load blob: .* due to access control checks\.$/,
  /NotReadableError: The I\/O read operation failed\.$/,
];

/**
 * WebKit on Linux gives two threads that draw videos at the same time each other's
 * pictures. So whoever wants to look at one waits until only the page draws.
 */
export async function whenThreadsRest(page: Page): Promise<void> {
  for (let quiet = 0; quiet < 5; quiet = page.workers().length === 0 ? quiet + 1 : 0) await page.waitForTimeout(200);
}

interface Fixtures {
  phone: Phone;
  /** Collects what goes wrong inside of the page. A test fails when there is something. */
  problems: string[];
}

export const test = base.extend<Fixtures>({
  phone: async ({}, provide) => {
    const phone = await Phone.start({ turn: () => [] });
    await provide(phone);
    await phone.stop();
  },
  baseURL: async ({ phone }, provide) => provide(phone.url),
  // The usual contexts count as private windows, in which Safari does not keep any files.
  context: async ({ playwright, browserName }, provide) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'profile-'));
    const context = await playwright[browserName].launchPersistentContext(profile);
    await provide(context);
    await context.close();
    await rm(profile, { recursive: true, force: true });
  },
  problems: [
    async ({ context }, provide, info) => {
      const problems: string[] = [];
      const diary: string[] = [];
      const began = performance.now();
      const note = (what: string) => diary.push(`${((performance.now() - began) / 1000).toFixed(1).padStart(6)} s  ${what}`);
      context.on('page', (page) => {
        page.on('framenavigated', (frame) => note(`Now at ${frame.url()}`));
        page.on('crash', () => note('It crashed.'));
      });
      const report = (what: string) => {
        if (!EXPECTED.some((one) => one.test(what))) problems.push(what);
      };
      context.on('weberror', (error) => {
        note(`Not caught: ${String(error.error())}`);
        report(String(error.error()));
      });
      context.on('console', (message) => {
        note(`${message.type()}: ${message.text()}`);
        if (message.type() === 'error') report(message.text());
      });
      await provide(problems);
      if (info.errors.length > 0 || problems.length > 0) console.info(`What the page did:\n${diary.join('\n')}`);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
