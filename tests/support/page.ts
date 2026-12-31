import type { Locator, Page } from '@playwright/test';
import { sharp } from '../../src/server/sharp.ts';
import { decodeBarcode } from './media.ts';

/** What somebody does on the pages of the app, with a server behind them or not. */

/** A door that stays closed until the test has seen what it wanted to see. */
export function door() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

export const isPhone = (page: Page): Promise<boolean> => page.evaluate(() => matchMedia('(pointer: coarse)').matches);

/** With a finger on a phone, otherwise with the mouse. */
export async function press(target: Locator): Promise<void> {
  await ((await isPhone(target.page())) ? target.tap() : target.click());
}

/** Chooses files in the picker that a button opens. */
export async function choose(button: Locator, files: string[]): Promise<void> {
  const [chooser] = await Promise.all([button.page().waitForEvent('filechooser'), press(button)]);
  await chooser.setFiles(files);
}

export const button = (page: Page, name: string | RegExp): Locator =>
  page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true });

/** What folds a part of the page in and out. */
export const fold = (page: Page, title: RegExp): Locator => page.locator('summary').filter({ hasText: title, visible: true });

/** What the AI is doing, in the words of the page. */
export const activity = (page: Page): Locator => page.getByRole('region', { name: 'İlerleme' }).getByRole('status');

/** The id of the project that the page shows. */
export async function projectOf(page: Page): Promise<string> {
  await page.waitForURL(/\/projects\/[^/]+/);
  return /\/projects\/([^/?#]+)/.exec(page.url())![1]!;
}

/** Reads the bar code of what a part of the page shows right now. `rotate`: degrees that put it upright. */
export async function readPicture(target: Locator, { rotate = 0 } = {}): Promise<string> {
  const picture = await target.screenshot({ animations: 'disabled' });
  return decodeBarcode(rotate === 0 ? picture : await sharp(picture).rotate(rotate).png().toBuffer());
}

/** The picture of the film in the editor. */
export const previewOf = (page: Page): Locator => page.getByRole('region', { name: 'Önizleme' }).locator('.__remotion-player');

export const range = (id: number, from: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${id}:${from + index}`);
