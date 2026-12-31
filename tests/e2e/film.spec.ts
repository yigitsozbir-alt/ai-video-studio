import type { Page } from '@playwright/test';
import { documentDuration } from '../../src/core/document.ts';
import { Failure } from '../support/claude.ts';
import { change, compose, FINISH, simple, submit } from '../support/film.ts';
import { readFrames, readSound, tone, toneLevel } from '../support/media.ts';
import { activity, button, choose, door, download, expect, fold, press, projectOf, range, readPicture, test, type App } from './app.ts';

/** From footage and a wish to an MP4, the way somebody does it in the browser. */

let footage: string[];
let later: string;
test.beforeAll(async ({ app }) => {
  footage = await Promise.all([
    app.video('bir.mp4', { id: 1, frames: 90, sound: tone(300, 0.3) }),
    app.video('iki.mp4', { id: 2, frames: 90, sound: tone(700, 0.3) }),
  ]);
  later = await app.video('sonradan.mp4', { id: 3, frames: 60 });
});

const makeFilm = (app: App, wait: Promise<void> = Promise.resolve()) => {
  app.claude.script = {
    turn: async ({ number }) => {
      if (number === 1) return [compose];
      if (number > 2) return [FINISH];
      await wait;
      return [submit()];
    },
  };
};

/**
 * Waits until the footage lies there, as somebody would who looks at it before writing. WebKit has
 * twice lost a text that was entered 50 ms after the page had changed. Nobody writes that fast.
 */
const lookAtFootage = (page: Page, count: number) => expect(page.getByText('0:03')).toHaveCount(count);

/** The footage is prepared and measured before that, which takes a while on a computer that has just started. */
const untilItThinks = (page: Page) => expect(activity(page)).toHaveText('Claude kurguyu düşünüyor', { timeout: 60_000 });

test('makes a film from two videos and a wish, and changes it with words @phone', async ({ page, app }) => {
  const planning = door();
  makeFilm(app, planning.opened);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' }).fill('Kısa ve sakin bir film olsun.');
  // Without files the button asks for them first, and the film begins by itself once they have arrived.
  await choose(button(page, 'Videoyu hazırla'), footage);
  const projectId = await projectOf(page);

  await test.step('it shows what is being done', async () => {
    await untilItThinks(page);
    const progress = page.getByRole('region', { name: 'İlerleme' });
    await expect(progress.getByRole('listitem').filter({ hasText: 'Kurgu' })).toHaveAttribute('aria-current', 'step');
    await expect(page.getByText('V1 izlendi.')).toBeVisible();
    await expect(page.getByText('Sakin bir müzik yazıyorum.')).toBeVisible();
    await expect(page).toHaveTitle(/^Claude kurguyu düşünüyor/);
    planning.open();
  });

  const heading = page.getByRole('heading', { level: 1, name: 'Çubukların dansı' });
  const video = page.locator('video');
  await test.step('the finished film plays in the page', async () => {
    await expect(heading).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText('Çubuklar dans eder.')).toBeVisible();
    await expect(page.getByText('0:03, 3 sahne, 1920×1080')).toBeVisible();
    const cover = await page.request.get((await video.getAttribute('poster'))!);
    expect(cover.headers()['content-type']).toBe('image/webp');
    await expect.poll(() => video.evaluate((one: HTMLVideoElement) => [one.videoWidth, Math.round(one.duration * 10)])).toEqual([1920, 30]);
    // The controls would cover a part of the picture.
    await video.evaluate((one: HTMLVideoElement) => Object.assign(one, { controls: false, currentTime: 1.51 }));
    await expect.poll(() => readPicture(video)).toBe('2:45');
  });

  await test.step('and is a real MP4', async () => {
    const { file, name } = await download(app, page.getByRole('link', { name: 'İndir' }));
    // Safari on a Mac writes a letter and its dots apart.
    expect(name.normalize()).toBe('Çubukların dansı.mp4');
    expect(await readFrames(file)).toEqual([...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30)]);
    const sound = await readSound(file);
    expect(toneLevel(sound, 440, 1.2, 1.8)).toBeGreaterThan(0.02);
    expect(toneLevel(sound, 300, 0.2, 0.8)).toBeGreaterThan(0.02);
    expect(toneLevel(sound, 700, 1.2, 1.8)).toBeLessThan(0.003);
  });

  const versions = page.getByRole('region', { name: 'Sürümler' });
  await test.step('words change it', async () => {
    app.claude.script = { turn: ({ number }) => (number === 1 ? [change({ action: 'set', id: 's1', fields: { out: 1.2 } })] : [FINISH]) };
    await page.getByRole('textbox', { name: 'Neyi değiştirelim?' }).fill('Başı daha kısa olsun.');
    await press(button(page, 'Değiştir'));
    await expect(page.getByRole('heading', { name: 'İstediğiniz değişiklik' })).toBeVisible();
    await expect(versions.getByText('2. sürüm')).toBeVisible();
    await expect(heading).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole('textbox', { name: 'Neyi değiştirelim?' })).toHaveValue('');
    const { file } = await download(app, page.getByRole('link', { name: 'İndir' }));
    expect(await readFrames(file)).toEqual([...range(1, 15, 21), ...range(2, 30, 24), ...range(1, 60, 30)]);
  });

  await test.step('the earlier version is still there', async () => {
    await press(button(page, /^1\. sürüm /));
    await expect(page.getByText('Bu sürüm timeline’da değil.')).toBeVisible();
    await press(button(page, 'Bu sürüme dön'));
    await expect(button(page, /^1\. sürüm Timeline’da/)).toBeVisible();
    expect(documentDuration(await app.documentOf(projectId))).toBe(90);
  });
});

test('puts what was changed by hand into the video, and keeps it when the AI goes on @phone', async ({ page, app, hasTouch }) => {
  makeFilm(app);
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), footage);
  const projectId = await projectOf(page);
  await lookAtFootage(page, 2);
  await page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' }).fill('Kısa ve sakin bir film olsun.');
  await press(button(page, 'Videoyu hazırla'));
  await expect(page.getByRole('heading', { level: 1, name: 'Çubukların dansı' })).toBeVisible({ timeout: 90_000 });

  await test.step('a scene goes away on the timeline', async () => {
    await press(page.getByRole('link', { name: 'Timeline’da aç' }));
    await press(page.locator('[data-clip]').filter({ hasText: 'bir.mp4' }).last());
    if (hasTouch) await press(button(page, 'Klibi sil'));
    else await page.keyboard.press('Delete');
    await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
    await press(page.getByRole('link', { name: 'Videoya dön' }));
  });

  await test.step('the video follows', async () => {
    await expect(page.getByText('Timeline’da elle yaptığınız değişiklikler bu videoda yok')).toBeVisible();
    await press(button(page, 'Videoyu güncelle'));
    await expect(page.getByRole('status').filter({ hasText: 'Video güncelleniyor' })).toBeVisible();
    await expect(page.getByText('0:02, 2 sahne, 1920×1080')).toBeVisible({ timeout: 90_000 });
    const { file } = await download(app, page.getByRole('link', { name: 'İndir' }));
    expect(await readFrames(file)).toEqual([...range(1, 15, 30), ...range(2, 30, 30)]);
  });

  await test.step('the next change begins with it', async () => {
    app.claude.script = { turn: ({ number }) => (number === 1 ? [change({ action: 'set', id: 's1', fields: { out: 1.2 } })] : [FINISH]) };
    await page.getByRole('textbox', { name: 'Neyi değiştirelim?' }).fill('Başı daha kısa olsun.');
    await press(button(page, 'Değiştir'));
    await expect(activity(page)).toBeVisible();
    await expect(page.getByText(/^0:02, 2 sahne/)).toBeVisible({ timeout: 90_000 });
    expect(documentDuration(await app.documentOf(projectId))).toBe(45);
  });

  await test.step('and can be had again', async () => {
    await expect(page.getByRole('heading', { name: 'Elle düzenlenenler' })).toBeVisible();
    await press(button(page, 'Geri getir'));
    await expect.poll(async () => documentDuration(await app.documentOf(projectId))).toBe(60);
  });

  await test.step('a version that nobody needs is deleted', async () => {
    await press(button(page, '2. sürümü sil'));
    await press(button(page, 'Sürümü sil'));
    await expect(page.getByText('2. sürüm')).toBeHidden();
    expect(documentDuration(await app.documentOf(projectId))).toBe(60);
  });
});

test('takes in footage that comes later, and starts over when it is asked to @phone', async ({ page, app }) => {
  makeFilm(app);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' }).fill('Kısa ve sakin bir film olsun.');
  await choose(button(page, 'Videoyu hazırla'), footage);
  const projectId = await projectOf(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Çubukların dansı' })).toBeVisible({ timeout: 90_000 });

  await test.step('a new scene goes to the end of the film', async () => {
    const shot = { id: 's4', source: 'V3', in: 0.5, out: 1.5, volume: 0, why: 'Sonradan geldi.' };
    app.claude.script = { turn: ({ number }) => (number === 1 ? [change({ action: 'insert', list: 'shots', item: shot, after: 's3' })] : [FINISH]) };
    await press(fold(page, /^Çekimler/));
    await choose(button(page, 'Dosya ekle'), [later]);
    await page.getByRole('textbox', { name: 'Neyi değiştirelim?' }).fill('Yeni çekimi sona ekle.');
    await press(button(page, 'Değiştir'));
    await expect(page.getByText('0:04, 4 sahne, 1920×1080')).toBeVisible({ timeout: 90_000 });
    // It is still open, although the upload that needed it is long done.
    await expect(button(page, 'sonradan.mp4: sil')).toBeVisible();
    const { file } = await download(app, page.getByRole('link', { name: 'İndir' }));
    expect(await readFrames(file)).toEqual([...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30), ...range(3, 15, 30)]);
  });

  await test.step('another film can be made of the same footage', async () => {
    app.claude.script = { turn: simple };
    await press(button(page, 'Baştan yeni bir kurgu iste'));
    await page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' }).fill('Tek çekim yeter.');
    await press(button(page, 'Yeni kurguyu hazırla'));
    await expect(page.getByRole('heading', { level: 1, name: 'Yalın' })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole('region', { name: 'Sürümler' }).getByText('3. sürüm')).toBeVisible();
  });

  await test.step('a file says where it plays before it is deleted', async () => {
    const dialog = page.getByRole('dialog', { name: 'Dosyayı sil' });
    await press(button(page, 'bir.mp4: sil'));
    await expect(dialog).toContainText('bir.mp4 timeline’da ve 1., 2. ve 3. sürümde kullanılıyor.');
    await press(dialog.getByRole('button', { name: 'Vazgeç' }));
    await expect(dialog).toBeHidden();
    await press(button(page, 'sonradan.mp4: sil'));
    await expect(dialog).toContainText('sonradan.mp4 2. sürümde kullanılıyor.');
    await press(dialog.getByRole('button', { name: 'Her yerden sil' }));
    await expect(button(page, 'sonradan.mp4: sil')).toHaveCount(0);
    const videos = async () => (await app.openProject(projectId)).assets.filter(({ kind }) => kind === 'video').map(({ name }) => name);
    await expect.poll(async () => (await videos()).toSorted()).toEqual(['bir.mp4', 'iki.mp4']);
  });
});

test('goes on by itself after a power cut', async ({ page, app }) => {
  const never = door();
  makeFilm(app, never.opened);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' }).fill('Kısa ve sakin bir film olsun.');
  await choose(button(page, 'Videoyu hazırla'), footage);
  await untilItThinks(page);
  await app.stopServer('SIGKILL');
  makeFilm(app);
  never.open();
  await app.startServer();
  // The page was open all the time.
  await expect(page.getByRole('heading', { level: 1, name: 'Çubukların dansı' })).toBeVisible({ timeout: 90_000 });
  const { file } = await download(app, page.getByRole('link', { name: 'İndir' }));
  expect(await readFrames(file)).toEqual([...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30)]);
});

test('keeps what is written before the page is ready @phone', async ({ page }) => {
  const scripts = door();
  await page.route(/\.js(\?|$)/, async (route) => {
    await scripts.opened;
    await route.continue();
  });
  await page.goto('/', { waitUntil: 'commit' });
  const wish = page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' });
  await wish.fill('Kısa ve sakin bir film olsun.');
  await page.getByLabel('Süre').selectOption({ label: '15 saniye' });
  // Too early to do anything, but it does no harm.
  await press(button(page, 'Videoyu hazırla'));
  scripts.open();
  // The examples disappear as soon as the page knows the wish.
  await expect(page.getByText('Örnekler:')).toBeHidden();
  await choose(button(page, 'Dosya seç'), [footage[0]!]);
  await projectOf(page);
  await expect(wish).toHaveValue('Kısa ve sakin bir film olsun.');
  await expect(page.getByLabel('Süre')).toHaveValue('15');
});

test('gives the wish back when it is stopped, and tells why something failed @phone', async ({ page, app }) => {
  const never = door();
  makeFilm(app, never.opened);
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [footage[0]!]);
  await projectOf(page);
  await lookAtFootage(page, 1);
  const wish = page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' });
  await wish.fill('Kısa ve sakin bir film olsun.');
  await page.getByLabel('Süre').selectOption({ label: '15 saniye' });
  await press(button(page, 'Videoyu hazırla'));
  await untilItThinks(page);

  await press(button(page, 'Durdur'));
  await press(page.getByRole('dialog').getByRole('button', { name: 'Durdur' }));
  await expect(wish).toHaveValue('Kısa ve sakin bir film olsun.');
  await expect(page.getByLabel('Süre')).toHaveValue('15');
  never.open();
  // It survives a reload, too.
  await page.reload();
  await expect(wish).toHaveValue('Kısa ve sakin bir film olsun.');

  const failed = page.getByRole('heading', { level: 1, name: 'Video tamamlanamadı' });
  await test.step('a failure is told in the words of the service', async () => {
    const turn = () => {
      throw new Failure(400, 'invalid_request_error', 'Your credit balance is too low.');
    };
    app.claude.script = { turn };
    await press(button(page, 'Videoyu hazırla'));
    await expect(failed).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Your credit balance is too low.')).toBeVisible();
    // Nothing is lost: the wish can be changed, and the footage is still there.
    await press(button(page, 'İsteği değiştir'));
    await expect(wish).toHaveValue('Kısa ve sakin bir film olsun.');
    await wish.fill('Daha kısa bir film olsun.');
    await press(button(page, 'Videoyu hazırla'));
    await expect(failed).toBeVisible({ timeout: 60_000 });
  });

  await test.step('and trying again goes on from there', async () => {
    app.claude.script = { turn: simple };
    await page.reload();
    await press(button(page, 'Yeniden dene'));
    await expect(page.getByRole('heading', { level: 1, name: 'Yalın' })).toBeVisible({ timeout: 90_000 });
    const { file } = await download(app, page.getByRole('link', { name: 'İndir' }));
    expect(await readFrames(file)).toEqual(range(1, 0, 30));
  });
});
