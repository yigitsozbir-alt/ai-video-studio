import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test as base } from '@playwright/test';
import { Phone } from './phone.ts';

export { expect };
export * from '../support/page.ts';

/** What is no problem of the page: words that only other browsers than Safari know, and the buttons of its own player. */
const EXPECTED = [/^Viewport argument key "interactive-widget" not recognized/, /^Button failed to load, iconName = /];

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
    async ({ context }, provide) => {
      const problems: string[] = [];
      context.on('weberror', (error) => problems.push(String(error.error())));
      context.on('console', (message) => {
        if (message.type() === 'error' && !EXPECTED.some((one) => one.test(message.text()))) problems.push(message.text());
      });
      await provide(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
