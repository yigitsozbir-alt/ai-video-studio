import type { Page } from '@playwright/test';
import { button, choose, expect, press, projectOf, test } from './page.ts';

/** What happens before anything can be done. */

const elsewhere = (page: Page) => page.getByRole('heading', { name: 'Uygulama başka bir sekmede açık' });

test('works in one tab at a time', async ({ page, context }) => {
  await page.goto('/');
  await expect(button(page, 'Dosya seç')).toBeVisible();
  const other = await context.newPage();
  await other.goto('/');
  await expect(elsewhere(other)).toBeVisible();
  await press(button(other, 'Burada kullan'));
  await expect(button(other, 'Dosya seç')).toBeVisible();
  // Otherwise both would write to the same files.
  await expect(elsewhere(page)).toBeVisible();
  await expect(button(page, 'Dosya seç')).toHaveCount(0);
});

test('is loaded once when somebody opens it again', async ({ page, phone }) => {
  await page.goto('/');
  await expect(button(page, 'Dosya seç')).toBeVisible();
  // The page that is left loses its hold on the app, and must not take that for somebody else’s doing.
  await page.goto('/');
  await expect(button(page, 'Dosya seç')).toBeVisible();
  await page.reload();
  await expect(button(page, 'Dosya seç')).toBeVisible();
  expect(phone.visits).toBe(3);
});

test('does not take its files for broken when it is left in the middle of reading them', async ({ page, phone }) => {
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [await phone.video('bir.mp4', { id: 1, frames: 900, width: 1920, height: 1080 })]);
  await projectOf(page);
  // The file has arrived, and is being prepared.
  await expect(page.locator('[data-asset]')).toBeVisible();
  // Safari does this in a page that is being left, for a few milliseconds.
  await page.evaluate(() => {
    const error = new DOMException('The I/O read operation failed.', 'NotReadableError');
    const fail = () => Promise.reject(error);
    Object.assign(Blob.prototype, { arrayBuffer: fail, text: fail, stream: () => new ReadableStream({ start: (controller) => controller.error(error) }) });
  });
  await page.waitForTimeout(3000);
  await expect(page.getByText('0:30')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('0:30')).toBeVisible({ timeout: 60_000 });
});

test('says so when the browser does not give the files, instead of showing none', async ({ page, phone, problems }) => {
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [await phone.video('bir.mp4', { id: 1, frames: 30 })]);
  await projectOf(page);
  await expect(page.getByText('bir.mp4')).toBeVisible();

  const broken = page.getByRole('heading', { name: 'Uygulama açılamadı' });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('works') !== null) return;
    IDBFactory.prototype.open = () => {
      throw new DOMException('Connection to Indexed Database server lost.', 'UnknownError');
    };
  });
  await page.goto('/');
  await expect(broken).toBeVisible();
  await expect(page.getByText('Connection to Indexed Database server lost.')).toBeVisible();
  expect(problems.splice(0)).toEqual([expect.stringContaining('The app could not start: ')]);

  await page.evaluate(() => sessionStorage.setItem('works', 'yes'));
  await press(button(page, 'Yeniden dene'));
  await expect(page.getByRole('region', { name: 'Videolarınız' }).getByRole('listitem')).toHaveCount(1);
});

test('does not leave anybody waiting for a browser that never answers', async ({ page, problems }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => new EventTarget() as IDBOpenDBRequest;
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Uygulama açılamadı' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Waiting for the storage')).toBeVisible();
  expect(problems.splice(0)).toEqual([expect.stringContaining('It is still waiting for the storage.')]);
});
