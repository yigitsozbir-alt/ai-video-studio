import { networkInterfaces } from 'node:os';
import { tone } from '../support/media.ts';
import { button, expect, press, previewOf, readPicture, test } from './app.ts';
import { add, clipsOf, deselect, goTo, isPhone, openTimeline } from './studio.ts';

/**
 * A phone in the same network opens the app over a plain address, where the
 * browser takes away everything that it only allows to secure pages.
 */

const address = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry && !entry.internal && entry.family === 'IPv4')?.address;

test.use({ baseURL: async ({ app }, provide) => provide(app.url.replace('localhost', address ?? 'localhost')) });

test('works over a plain address in the local network @phone @webkit', async ({ page, app }) => {
  test.skip(!address, 'This computer has no address in a network.');
  const footage = [await app.video('ağ.mp4', { id: 4, frames: 60, sound: tone(300, 0.3) })];
  const projectId = await openTimeline(page, footage);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await add(page, 'ağ.mp4');
  await expect(clipsOf(page)).toHaveCount(1);
  await expect.poll(() => app.outline(projectId)).toEqual([['ağ.mp4 0+60 (0)']]);
  await deselect(page);

  /** How far the picture is from the frame it should show. An iPhone is only asked for tenths of a second. */
  const distance = async (frame: number) => {
    const [video, shown] = (await readPicture(previewOf(page))).split(':').map(Number);
    return video === 4 ? Math.abs(shown! - frame) : Number.POSITIVE_INFINITY;
  };
  const tolerance = (await isPhone(page)) ? 2 : 0;

  await goTo(page, 20);
  await expect.poll(() => distance(20)).toBeLessThanOrEqual(tolerance);
  await press(button(page, 'Oynat'));
  // Sound comes from audio elements here.
  await expect
    .poll(() => page.evaluate(() => [...document.querySelectorAll('audio')].some((one) => !one.paused && one.currentTime > 0.7)))
    .toBe(true);
  await expect(button(page, 'Oynat')).toBeVisible();
  await expect.poll(() => distance(59)).toBeLessThanOrEqual(tolerance);
});
