import type { Page } from '@playwright/test';
import { button, expect, press, test } from './page.ts';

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
