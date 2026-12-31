import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { readFrames, readSound, tone, toneLevel, wav } from '../support/media.ts';
import { button, download, expect, fold, isPhone, press, previewOf, range, readPicture, test } from './app.ts';
import { add, clipsOf, deselect, drag, Finger, goTo, handleOf, middleOf, openTimeline, pick } from '../support/studio.ts';

/** Looking at the timeline and correcting it by hand. */

let footage: string[];
let music: string;
test.beforeAll(async ({ app }) => {
  footage = await Promise.all([
    app.video('bir.mp4', { id: 1, frames: 90, sound: tone(300, 0.3) }),
    app.video('iki.mp4', { id: 2, frames: 60, sound: tone(700, 0.3) }),
  ]);
  music = path.join(app.folder, 'müzik.wav');
  await writeFile(music, wav(8, tone(1100, 0.3)));
});

test('the MP4 shows what the timeline showed @phone', async ({ page, app }) => {
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+90 (0)', 'iki.mp4 90+60 (0)']]);
  await deselect(page);

  await test.step('a piece is cut out of the middle', async () => {
    await goTo(page, 30);
    await press(button(page, 'Oynatma çizgisinden böl'));
    await goTo(page, 60);
    await press(button(page, 'Oynatma çizgisinden böl'));
    await expect(clipsOf(page)).toHaveCount(4);
    await pick(clipsOf(page).nth(1));
    await press(button(page, 'Klibi sil'));
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+30 (0)', 'bir.mp4 30+30 (60)', 'iki.mp4 60+60 (0)']]);
  });

  await test.step('going back and forth changes nothing', async () => {
    await press(button(page, 'Geri al'));
    await expect(clipsOf(page)).toHaveCount(4);
    await press(button(page, 'Yinele'));
    await expect(clipsOf(page)).toHaveCount(3);
  });

  await test.step('the preview is exact to the frame', async () => {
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
  const { file } = await download(app, dialog.getByRole('link', { name: 'İndir' }));
  expect(await readFrames(file)).toEqual([...range(1, 0, 30), ...range(1, 60, 30), ...range(2, 0, 60)]);
  const sound = await readSound(file);
  expect(toneLevel(sound, 300, 0.2, 1.8)).toBeGreaterThan(0.1);
  expect(toneLevel(sound, 700, 0.2, 1.8)).toBeLessThan(0.003);
  expect(toneLevel(sound, 700, 2.2, 3.8)).toBeGreaterThan(0.1);

  await test.step('it is only deleted after a question', async () => {
    const question = dialog.getByText('Bu video silinsin mi?');
    await press(dialog.getByRole('button', { name: 'Bu videoyu sil' }));
    await expect(question).toBeVisible();
    await press(dialog.getByRole('button', { name: 'Vazgeç' }));
    await expect(question).toBeHidden();
    await press(dialog.getByRole('button', { name: 'Bu videoyu sil' }));
    await press(dialog.getByRole('button', { name: 'Sil', exact: true }));
    await expect(dialog.locator('[data-export]')).toHaveCount(0);
  });
});

test('a mouse trims, moves and layers', async ({ page, app }) => {
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await expect(clipsOf(page)).toHaveCount(2);
  const [first, second] = [clipsOf(page, 'bir.mp4'), clipsOf(page, 'iki.mp4')];
  /** Pixels per frame. */
  const scale = (await first.boundingBox())!.width / 90;

  await test.step('from the end', async () => {
    await press(first);
    await drag(page, handleOf(first, 'end'), { x: -30 * scale }, async () => {
      // What is cut can be seen while it is being cut.
      await expect.poll(() => readPicture(previewOf(page))).toBe('1:59');
    });
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+60 (0)', 'iki.mp4 60+60 (0)']]);
  });

  await test.step('from the start', async () => {
    await drag(page, handleOf(first, 'start'), { x: 15 * scale }, async () => {
      await expect.poll(() => readPicture(previewOf(page))).toBe('1:15');
    });
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+45 (15)', 'iki.mp4 45+60 (0)']]);
  });

  await test.step('no further than there is footage', async () => {
    await drag(page, handleOf(first, 'start'), { x: -400 });
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+60 (0)', 'iki.mp4 60+60 (0)']]);
  });

  await test.step('the order changes', async () => {
    await drag(page, second, { x: -80 * scale }, async () => {
      await expect(page.getByTestId('landing')).toBeVisible();
    });
    await expect.poll(() => app.outline(projectId)).toEqual([['iki.mp4 0+60 (0)', 'bir.mp4 60+60 (0)']]);
  });

  await test.step('Escape puts it back', async () => {
    await drag(page, second, { x: 90 * scale }, () => page.keyboard.press('Escape'));
    await page.keyboard.press('Control+z');
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+60 (0)', 'iki.mp4 60+60 (0)']]);
  });

  await test.step('and one goes above the other', async () => {
    await drag(page, second, { x: -45 * scale, y: -90 });
    await expect.poll(() => app.outline(projectId)).toEqual([['iki.mp4 15+60 (0)'], ['bir.mp4 0+60 (0)']]);
    await goTo(page, 20);
    await expect.poll(() => readPicture(previewOf(page))).toBe('2:5');
    await goTo(page, 14);
    await expect.poll(() => readPicture(previewOf(page))).toBe('1:14');
  });
});

test('a finger scrolls, lifts and trims @phone @chromium', async ({ page, app }) => {
  test.skip(!(await isPhone(page)), 'There is no finger here.');
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await deselect(page);
  await goTo(page, 0);
  const finger = await Finger.on(page);
  const [first, second] = [clipsOf(page, 'bir.mp4'), clipsOf(page, 'iki.mp4')];

  await test.step('a quick movement scrolls and leaves the clips alone', async () => {
    await finger.down(first);
    await finger.move({ x: -100 }, 6);
    await finger.up();
    await expect.poll(() => page.getByTestId('timeline').evaluate((node) => node.scrollLeft)).toBeGreaterThan(40);
    await expect(page.getByTestId('timecode')).not.toHaveText('00:00:00');
    await expect(first).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+90 (0)', 'iki.mp4 90+60 (0)']]);
  });

  await test.step('a long press picks a clip up', async () => {
    await goTo(page, 90);
    await finger.down(second);
    await page.waitForTimeout(400);
    await finger.move({ x: -170 });
    await expect(page.getByTestId('landing')).toBeVisible();
    await finger.up();
    await expect.poll(() => app.outline(projectId)).toEqual([['iki.mp4 0+60 (0)', 'bir.mp4 60+90 (0)']]);
  });

  await test.step('a tap reaches the clip beside, even through the handle that lies above it', async () => {
    await goTo(page, 60);
    const beside = (await handleOf(second, 'end').boundingBox())!;
    await page.touchscreen.tap(beside.x + beside.width / 2, beside.y + beside.height / 2);
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await pick(second);
    expect(await app.outline(projectId)).toEqual([['iki.mp4 0+60 (0)', 'bir.mp4 60+90 (0)']]);
  });

  await test.step('the edges of the chosen clip can be pulled', async () => {
    await goTo(page, 60);
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await finger.down(handleOf(second, 'end'));
    await finger.move({ x: -40 });
    await finger.up();
    // 60 pixels are one second.
    await expect.poll(() => app.outline(projectId)).toEqual([['iki.mp4 0+40 (0)', 'bir.mp4 40+90 (0)']]);
  });
});

test('sound of its own, louder, softer and silent @phone', async ({ page, app }) => {
  const projectId = await openTimeline(page, [...footage, music]);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await goTo(page, 30);
  await add(page, 'müzik.wav');
  // Music ends with the picture.
  await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+90 (0)', 'iki.mp4 90+60 (0)'], ['müzik.wav 30+120 (0)']]);

  const phone = await isPhone(page);
  const openSound = async (name: string) => {
    await pick(clipsOf(page, name));
    // A window shows it at once where there is nothing but sound.
    if (phone) await press(button(page, 'Ses'));
    else if (name !== 'müzik.wav') await press(fold(page, /^Ses/));
  };
  await openSound('müzik.wav');
  const volume = page.getByRole('slider', { name: 'Ses düzeyi' });
  await volume.focus();
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  const volumeOf = async () => (await app.documentOf(projectId)).tracks.at(-1)!.clips.map((clip) => ('volume' in clip ? clip.volume : null));
  await expect.poll(volumeOf).toEqual([expect.closeTo(0.16, 2)]);
  if (phone) await press(button(page, 'Bitti'));
  await openSound('bir.mp4');
  await press(button(page, 'Sesi kapat'));
  await expect(button(page, 'Sesi aç')).toBeVisible();
  if (phone) await press(button(page, 'Bitti'));
  await expect.poll(async () => (await app.documentOf(projectId)).tracks.map(({ clips }) => clips.map((clip) => 'muted' in clip && clip.muted))).toEqual([[true, false], [false]]);
});

test('what lies on a shot goes with it @phone', async ({ page, app }) => {
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await deselect(page);
  await goTo(page, 90);
  await press(button(page, 'Yazı ekle'));
  const field = page.getByRole('textbox', { name: 'Yazı' });
  // The field is ready to be written in.
  await expect(field).toBeFocused();
  await page.keyboard.type('Denize indik');
  if (await isPhone(page)) await press(button(page, 'Bitti'));
  else await field.blur();
  await expect(clipsOf(page, 'Denize indik')).toBeVisible();
  const title = async () => (await app.outline(projectId)).find((track) => track[0]!.startsWith('Denize'));
  await expect.poll(title).toEqual([expect.stringMatching(/^Denize indik 90\+/)]);

  await press(clipsOf(page, 'bir.mp4'));
  await press(button(page, 'Klibi sil'));
  await expect.poll(title).toEqual([expect.stringMatching(/^Denize indik 0\+/)]);

  await press(clipsOf(page, 'iki.mp4'));
  await press(button(page, 'Klibi sil'));
  await expect(page.getByRole('alert').filter({ hasText: 'Klibin üzerindeki 1 yazı da silindi.' })).toBeVisible();
  await expect.poll(() => app.outline(projectId)).toEqual([]);
  await press(button(page, 'Geri al'));
  await expect.poll(title).toEqual([expect.stringMatching(/^Denize indik 0\+/)]);
});

test('a deleted file leaves the timeline, too @phone', async ({ page, app }) => {
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await deselect(page);
  if (await isPhone(page)) await press(button(page, 'Medya'));
  const dialog = page.getByRole('dialog', { name: 'Dosyayı sil' });

  await press(button(page, 'iki.mp4: sil'));
  await expect(dialog).toContainText('iki.mp4 hiçbir kurguda kullanılmıyor.');
  await press(dialog.getByRole('button', { name: 'Sil' }));
  await expect(button(page, 'iki.mp4: sil')).toHaveCount(0);

  await press(button(page, 'bir.mp4: sil'));
  await expect(dialog).toContainText('bir.mp4 timeline’da kullanılıyor.');
  await press(dialog.getByRole('button', { name: 'Her yerden sil' }));
  await expect(clipsOf(page)).toHaveCount(0);
  await expect.poll(async () => (await app.openProject(projectId)).assets).toEqual([]);
  await expect.poll(() => app.outline(projectId)).toEqual([]);
});

test('plays in time and stops at the end @phone', async ({ page }) => {
  await openTimeline(page, footage);
  await add(page, 'iki.mp4');
  await goTo(page, 0);
  await press(button(page, 'Oynat'));
  await expect(button(page, 'Duraklat')).toBeVisible();
  await expect.poll(() => page.getByTestId('timecode').textContent(), { intervals: [100] }).toMatch(/^00:01/);
  await expect(button(page, 'Oynat')).toBeVisible();
  await expect.poll(() => readPicture(previewOf(page))).toBe('2:59');
});

test('the timeline appears where it stays @phone', async ({ page, app }) => {
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await expect.poll(() => app.outline(projectId)).toHaveLength(1);
  await page.addInitScript(() => {
    const places = new Set<string>();
    Object.assign(window, { places });
    const look = () => {
      const box = document.querySelector('[data-clip]')?.getBoundingClientRect();
      if (box) places.add([box.x, box.y, box.width].map(Math.round).join(' '));
      requestAnimationFrame(look);
    };
    look();
  });
  await page.goto(`/projects/${projectId}/edit`);
  await expect(clipsOf(page)).toHaveCount(1);
  // Until everything has been measured. A tap in between would have met something else.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => [...(window as unknown as { places: Set<string> }).places])).toHaveLength(1);
});

test('nothing makes the page jump @phone', async ({ page }) => {
  await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  const phone = await isPhone(page);
  const place = () => page.evaluate(() => [window.scrollY, document.documentElement.scrollTop, document.body.scrollTop, document.body.firstElementChild!.getBoundingClientRect().top]);
  const open = async (tool: string) => {
    if (phone) await press(button(page, tool));
  };
  const close = async () => {
    if (phone) await press(button(page, 'Bitti'));
  };
  await open('Görüntü');
  await press(page.getByText('Sığdır').filter({ visible: true }).first());
  expect(await place()).toEqual([0, 0, 0, 0]);
  await close();
  await deselect(page);
  await open('Biçim');
  await press(page.getByText('9:16').filter({ visible: true }).first());
  expect(await place()).toEqual([0, 0, 0, 0]);
  await close();
  const box = (await previewOf(page).boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(9 / 16, 1);
  expect((await middleOf(page.getByTestId('timeline'))).y).toBeLessThan(page.viewportSize()!.height);
});
