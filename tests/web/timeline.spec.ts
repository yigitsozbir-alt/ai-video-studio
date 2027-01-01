import { readFrames, readSound, tone, toneLevel } from '../support/media.ts';
import { add, clipsOf, deselect, goTo, openTimeline, pick } from '../support/studio.ts';
import { button, expect, press, previewOf, range, readPicture, test, whenThreadsRest } from './page.ts';

/** Looking at the timeline and correcting it by hand, without a server. */

test('the MP4 shows what the timeline showed', async ({ page, phone }) => {
  await openTimeline(page, [
    await phone.video('bir.mp4', { id: 1, frames: 90, sound: tone(300, 0.3) }),
    await phone.video('iki.mp4', { id: 2, frames: 60, sound: tone(700, 0.3) }),
  ]);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await deselect(page);

  await test.step('a piece is cut out of the middle', async () => {
    await goTo(page, 30);
    await press(button(page, 'Oynatma çizgisinden böl'));
    await goTo(page, 60);
    await press(button(page, 'Oynatma çizgisinden böl'));
    await expect(clipsOf(page)).toHaveCount(4);
    await pick(clipsOf(page).nth(1));
    await press(button(page, 'Klibi sil'));
    await expect(clipsOf(page)).toHaveCount(3);
    await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
  });

  await test.step('it is still there after the page was loaded again', async () => {
    await page.reload();
    await expect(clipsOf(page)).toHaveCount(3);
  });

  await test.step('the preview is exact to the frame', async () => {
    await whenThreadsRest(page);
    for (const [frame, picture] of [[29, '1:29'], [30, '1:60'], [59, '1:89'], [60, '2:0']] as const) {
      await goTo(page, frame);
      await expect.poll(() => readPicture(previewOf(page))).toBe(picture);
    }
  });

  await press(button(page, 'Dışa aktar'));
  const dialog = page.getByRole('dialog', { name: 'Dışa aktar' });
  await press(dialog.getByText('720p'));
  await expect(dialog.getByText('MP4, 1280 × 720, 30 kare/sn, 0:04')).toBeVisible();
  await press(dialog.getByRole('button', { name: 'Videoyu oluştur' }));
  await expect(dialog.locator('[data-export="done"]')).toBeVisible({ timeout: 90_000 });
  await press(dialog.getByRole('button', { name: 'Kaydet' }));
  await expect.poll(() => phone.saved.length).toBe(1);
  const [file] = phone.saved;
  expect(await readFrames(file!)).toEqual([...range(1, 0, 30), ...range(1, 60, 30), ...range(2, 0, 60)]);
  const sound = await readSound(file!);
  expect(toneLevel(sound, 300, 0.2, 1.8)).toBeGreaterThan(0.1);
  expect(toneLevel(sound, 700, 0.2, 1.8)).toBeLessThan(0.003);
  expect(toneLevel(sound, 700, 2.2, 3.8)).toBeGreaterThan(0.1);
});

test('a copy has a life of its own', async ({ page, phone }) => {
  const footage = await phone.video('bir.mp4', { id: 1, frames: 90, sound: tone(300, 0.3) });
  await openTimeline(page, [footage]);
  await add(page, 'bir.mp4');
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
  const { hash } = new URL(page.url());

  await page.goto('/');
  const cards = page.getByRole('region', { name: 'Videolarınız' }).getByRole('listitem');
  const options = (name: RegExp) => page.getByRole('button', { name });
  await expect(cards).toHaveCount(1);
  await press(options(/: seçenekler$/));
  await press(button(page, 'Çoğalt'));
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: '(kopya)' })).toHaveCount(1);

  // The files are shared, so the original must not take them along.
  await press(options(/^Yeni video: seçenekler$/));
  await press(button(page, 'Sil'));
  await press(page.getByRole('dialog', { name: 'Videoyu sil' }).getByRole('button', { name: 'Videoyu sil' }));
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('(kopya)');

  await page.goto(`/${hash}`);
  await expect(page.getByRole('heading', { name: 'Bu video bulunamadı' })).toBeVisible();
  await page.goto('/');
  await press(cards.getByRole('link'));
  await press(page.getByRole('link', { name: 'Timeline’da aç' }));
  await whenThreadsRest(page);
  await goTo(page, 45);
  await expect.poll(() => readPicture(previewOf(page))).toBe('1:45');
});

test('the preview is exact while a thread is looking at the footage', async ({ page, phone, browserName }) => {
  test.skip(browserName === 'webkit' && process.platform === 'linux', 'See whenThreadsRest');
  await openTimeline(page, [
    await phone.video('bir.mp4', { id: 1, frames: 90 }),
    ...(await Promise.all([2, 3, 4].map((id) => phone.video(`${id}.mp4`, { id, frames: 900, width: 1280, height: 720 })))),
  ]);
  await add(page, 'bir.mp4');
  await deselect(page);
  const wrong: string[] = [];
  for (let jump = 1; jump <= 30; jump += 1) {
    const frame = (jump * 37) % 90;
    await goTo(page, frame);
    const began = performance.now();
    // A computer with few cores may need a while, as long as the picture is the right one in the end.
    await expect.poll(() => readPicture(previewOf(page)), { timeout: 20_000 }).toBe(`1:${frame}`).catch((error: unknown) => wrong.push(String(error)));
    const seconds = (performance.now() - began) / 1000;
    if (seconds > 2) console.info(`The picture of jump ${jump} came after ${seconds.toFixed(1)} s, with ${page.workers().length} threads at work.`);
  }
  expect(wrong).toEqual([]);
});
