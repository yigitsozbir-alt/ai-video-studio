import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { change, compose, FINISH, submit } from '../support/film.ts';
import { pictureTimes, readFrames, readSound, tone, toneLevel } from '../support/media.ts';
import { activity, button, choose, door, expect, press, projectOf, range, readPicture, test } from './page.ts';
import type { Phone } from './phone.ts';

/** From footage and a wish to an MP4, without a server. */

const footageFor = (phone: Phone) =>
  Promise.all([
    phone.video('bir.mp4', { id: 1, frames: 90, sound: tone(300, 0.3) }),
    phone.video('iki.mp4', { id: 2, frames: 90, sound: tone(700, 0.3) }),
  ]);

const wishFor = (page: Page) => page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' });
const titleOf = (page: Page) => page.getByRole('heading', { level: 1, name: 'Çubukların dansı' });

/** Hands the film over to the phone. */
async function save(page: Page, phone: Phone): Promise<string> {
  const { length } = phone.saved;
  await press(button(page, 'Kaydet'));
  await expect.poll(() => phone.saved.length).toBe(length + 1);
  return phone.saved.at(-1)!;
}

test('makes a film from two videos and a wish, and changes it with words', async ({ page, phone }) => {
  phone.script = { turn: ({ number }) => (number === 1 ? [compose, submit()] : [FINISH]) };
  await page.goto('/');
  await wishFor(page).fill('Kısa ve sakin bir film olsun.');
  // Without files the button asks for them first, and the film begins by itself once they have arrived.
  await choose(button(page, 'Videoyu hazırla'), await footageFor(phone));
  await projectOf(page);

  await test.step('the finished film plays in the page', async () => {
    await expect(titleOf(page)).toBeVisible({ timeout: 150_000 });
    await expect(page.getByText('Çubuklar dans eder.')).toBeVisible();
    await expect(page.getByText('0:03, 3 sahne, 1920×1080')).toBeVisible();
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((one: HTMLVideoElement) => [one.videoWidth, Math.round(one.duration * 10)])).toEqual([1920, 30]);
    // The controls would cover a part of the picture.
    await video.evaluate((one: HTMLVideoElement) => Object.assign(one, { controls: false, currentTime: 1.51 }));
    await expect.poll(() => readPicture(video)).toBe('2:45');
  });

  await test.step('and is a real MP4', async () => {
    const file = await save(page, phone);
    expect(await readFrames(file)).toEqual([...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30)]);
    expect((await pictureTimes(file)).map((time) => Math.round(time * 100) / 100)).toEqual(Array.from({ length: 90 }, (_, index) => index));
    const sound = await readSound(file);
    expect(toneLevel(sound, 440, 1.2, 1.8)).toBeGreaterThan(0.02);
    expect(toneLevel(sound, 300, 0.2, 0.8)).toBeGreaterThan(0.02);
    expect(toneLevel(sound, 700, 1.2, 1.8)).toBeLessThan(0.003);
  });

  await test.step('words change it', async () => {
    phone.script = { turn: ({ number }) => (number === 1 ? [change({ action: 'set', id: 's1', fields: { out: 1.2 } })] : [FINISH]) };
    await page.getByRole('textbox', { name: 'Neyi değiştirelim?' }).fill('Başı daha kısa olsun.');
    await press(button(page, 'Değiştir'));
    await expect(activity(page)).toBeVisible();
    await expect(titleOf(page)).toBeVisible({ timeout: 150_000 });
    const file = await save(page, phone);
    expect(await readFrames(file)).toEqual([...range(1, 15, 21), ...range(2, 30, 24), ...range(1, 60, 30)]);
  });

  await test.step('and it is still the same when the page is opened again', async () => {
    const before = await readFile(phone.saved.at(-1)!);
    await page.reload();
    await expect(titleOf(page)).toBeVisible();
    expect(before.equals(await readFile(await save(page, phone)))).toBe(true);
  });
});

test('goes on after the page was closed in the middle', async ({ page, context, phone }) => {
  const planning = door();
  phone.script = {
    turn: async ({ number }) => {
      if (number > 1) return [FINISH];
      await planning.opened;
      return [compose, submit()];
    },
  };
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), await footageFor(phone));
  await projectOf(page);
  const { hash } = new URL(page.url());
  await wishFor(page).fill('Kısa ve sakin bir film olsun.');
  await press(button(page, 'Videoyu hazırla'));
  await expect(activity(page)).toHaveText('Claude kurguyu düşünüyor', { timeout: 90_000 });
  const watched = phone.questions.length;

  const again = await test.step('while Claude thinks', async () => {
    await page.close();
    planning.open();
    const next = await context.newPage();
    await next.goto(`/${hash}`);
    await expect(activity(next)).toHaveText('Video oluşturuluyor', { timeout: 90_000 });
    // What Claude had seen until then was not asked for again.
    expect(phone.questions.filter(({ fields }) => !fields.includes('impression'))).toHaveLength(watched);
    return next;
  });

  await test.step('and while the film is drawn', async () => {
    const asked = phone.turns.length;
    await again.close();
    const last = await context.newPage();
    await last.goto(`/${hash}`);
    await expect(titleOf(last)).toBeVisible({ timeout: 150_000 });
    expect(phone.turns).toHaveLength(asked);
    expect(await readFrames(await save(last, phone))).toEqual([...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30)]);
  });
});

test('says what is wrong with a file and works with the others', async ({ page, phone, browserName }) => {
  // What the newest iPhones can record, but no other browser than Safari may be able to play.
  const professional = await phone.video('profesyonel.mov', { id: 3, frames: 30, encode: ['-c:v', 'prores_ks', '-pix_fmt', 'yuv422p10le'] });
  const old = await phone.video('eski.mov', { id: 4, frames: 30, encode: ['-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p'] });
  const [first] = await footageFor(phone);
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [professional, old, first!]);
  await expect(page.getByText('Bu dosya açılamadı. Dosya bozuk olabilir veya biçimi desteklenmiyor.')).toBeVisible();
  if (browserName === 'chromium') await expect(page.getByText('Bu cihazın tarayıcısı PRORES biçimindeki dosyaları açamıyor.')).toBeVisible();
  await expect(page.getByText('0:03')).toBeVisible();
});

test('makes its film although every second decoder fails', async ({ page, phone }) => {
  // Safari on a busy Mac did this to a video with which nothing was wrong.
  phone.inject(() => {
    let made = 0;
    window.VideoDecoder = new Proxy(VideoDecoder, {
      construct(Usual, [init]: [VideoDecoderInit]) {
        const decoder = new Usual(init);
        made += 1;
        if (made % 2 === 1) {
          decoder.decode = () => {
            decoder.close();
            init.error(new DOMException('Decoder failure', 'EncodingError'));
          };
        }
        return decoder;
      },
    });
  }, null);
  phone.script = { turn: ({ number }) => (number === 1 ? [compose, submit()] : [FINISH]) };
  await page.goto('/');
  await wishFor(page).fill('Kısa ve sakin bir film olsun.');
  await choose(button(page, 'Videoyu hazırla'), await footageFor(phone));
  await projectOf(page);
  await expect(titleOf(page)).toBeVisible({ timeout: 150_000 });
  expect(phone.turns[0]!.text).toContain('iki.mp4');
  expect(await readFrames(await save(page, phone))).toEqual([...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30)]);
});

test('does not promise a film where Claude cannot be asked', async ({ page, phone, problems }) => {
  phone.isInClaude = false;
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), await footageFor(phone));
  await projectOf(page);
  await expect(page.getByText('Kurguyu Claude yapıyor, ama bu sayfa ona ulaşamıyor.')).toBeVisible();
  // Browsers report that nobody answers there.
  expect(problems.splice(0).filter((problem) => !problem.includes('404 (Not Found)'))).toEqual([]);
});
