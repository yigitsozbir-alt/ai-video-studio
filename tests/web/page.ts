import { expect, test as base } from '@playwright/test';
import { Phone } from './phone.ts';

export { expect };
export * from '../support/page.ts';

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
  problems: [
    async ({ context }, provide) => {
      const problems: string[] = [];
      context.on('weberror', (error) => problems.push(String(error.error())));
      context.on('console', (message) => {
        if (message.type() === 'error') problems.push(message.text());
      });
      await provide(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
