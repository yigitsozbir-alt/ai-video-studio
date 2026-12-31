import { networkInterfaces } from 'node:os';
import { tone } from '../support/media.ts';
import { button, expect, isPhone, press, previewOf, readPicture, test } from './app.ts';
import { add, clipsOf, deselect, goTo, openTimeline } from '../support/studio.ts';

/**
 * A phone in the same network opens the app over a plain address, where the
 * browser takes away everything that it only allows to secure pages.
 */

const address = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry && !entry.internal && entry.family === 'IPv4')?.address;

test.use({ baseURL: async ({ app }, provide) => provide(app.url.replace('localhost', address ?? 'localhost')) });

test('works over a plain address in the local network @phone', async ({ page, app }) => {
  test.skip(!address, 'This computer has no address in a network.');
  await page.addInitScript(() => {
    const { start } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...when) {
      Object.assign(window, { mixer: this.context });
      return start.apply(this, when);
    };
  });
  const footage = [await app.video('ağ.mp4', { id: 4, frames: 60, sound: tone(300, 0.3) })];
  const projectId = await openTimeline(page, footage);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await add(page, 'ağ.mp4');
  await expect(clipsOf(page)).toHaveCount(1);
  await expect.poll(() => app.outline(projectId)).toEqual([['ağ.mp4 0+60 (0)']]);
  await deselect(page);

  /** How far the picture is from the frame it should show. */
  const distance = async (frame: number) => {
    const [video, shown] = (await readPicture(previewOf(page))).split(':').map(Number);
    return video === 4 ? Math.abs(shown! - frame) : Number.POSITIVE_INFINITY;
  };
  // Safari lets the page read videos by itself all the same. An iPhone's own player is only asked for tenths of a second.
  const canDecode = await page.evaluate(() => typeof VideoDecoder !== 'undefined');
  const tolerance = !canDecode && (await isPhone(page)) ? 2 : 0;
  /** For how many seconds there has been sound: from an audio element, or mixed by the page. */
  const heard = () =>
    page.evaluate(() => {
      const { mixer } = window as { mixer?: AudioContext };
      const elements = [...document.querySelectorAll('audio')].filter((one) => !one.paused);
      return Math.max(0, ...elements.map((one) => one.currentTime), mixer?.state === 'running' ? mixer.currentTime : 0);
    });

  await goTo(page, 20);
  await expect.poll(() => distance(20)).toBeLessThanOrEqual(tolerance);
  await press(button(page, 'Oynat'));
  await expect.poll(heard).toBeGreaterThan(0.7);
  await expect(button(page, 'Oynat')).toBeVisible();
  await expect.poll(() => distance(59)).toBeLessThanOrEqual(tolerance);
});
