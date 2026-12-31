import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { simple } from '../support/film.ts';
import { ffmpegBundled, readFrames, tone } from '../support/media.ts';
import { button, choose, download, expect, press, previewOf, projectOf, range, readPicture, test } from './app.ts';

/** A video that a phone recorded on its side. */

const NAME = 'yan çekim.mp4';
let lying: string;
test.beforeAll(async ({ app }) => {
  const upright = await app.video('düz.mp4', { id: 3, frames: 60, sound: tone(300, 0.3) });
  lying = path.join(app.folder, NAME);
  await ffmpegBundled(['-i', upright, '-vf', 'transpose=clock', '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'copy', lying]);
});

test('is turned with a button and stands upright in the film @phone', async ({ page, app }) => {
  app.claude.script = { turn: simple };
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [lying]);
  await projectOf(page);
  const cover = page.locator('[data-asset] img');
  await expect(cover).toBeVisible();
  for (let quarters = 0; quarters < 3; quarters += 1) await press(button(page, `${NAME}: döndür`));
  await expect.poll(() => readPicture(cover.locator('..'))).toMatch(/^3:/);

  await page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' }).fill('Kısa bir film olsun.');
  await press(button(page, 'Videoyu hazırla'));
  await expect(page.getByRole('heading', { level: 1, name: 'Yalın' })).toBeVisible({ timeout: 90_000 });
  const { file } = await download(app, page.getByRole('link', { name: 'İndir' }));
  expect(await readFrames(file)).toEqual(range(3, 0, 30));
});

test('is turned on the timeline, whose format follows', async ({ page, app }) => {
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [lying]);
  const projectId = await projectOf(page);
  await press(page.getByRole('link', { name: 'Kendim kurgulayacağım' }));
  await press(button(page, `${NAME}: timeline’a ekle`));
  const preview = previewOf(page);
  const ratio = async () => {
    const box = await preview.boundingBox();
    return box ? box.width / box.height : 0;
  };
  await expect.poll(ratio).toBeCloseTo(9 / 16, 1);
  await expect.poll(() => readPicture(preview, { rotate: 270 })).toBe('3:0');

  // The server is slower than the finger here, and every press counts.
  await page.route(/\/media\/[^/]+$/, async (route) => {
    if (route.request().method() === 'PATCH') await sleep(300);
    await route.continue();
  });
  for (let quarters = 0; quarters < 3; quarters += 1) await press(button(page, `${NAME}: döndür`));
  await expect.poll(ratio).toBeCloseTo(16 / 9, 1);
  await expect.poll(() => readPicture(preview)).toBe('3:0');
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await expect.poll(() => readPicture(preview)).toBe('3:0');
  expect((await app.documentOf(projectId)).settings.aspect).toBe('16:9');
});
