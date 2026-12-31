import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page, Route } from '@playwright/test';
import { simple } from '../support/film.ts';
import { tone, wav } from '../support/media.ts';
import { activity, button, choose, door, expect, press, projectOf, test, type App } from './app.ts';
import { add, clipsOf } from '../support/studio.ts';

/** How files get from somebody's device to the server. */

const WISH = 'Kısa ve sakin bir film olsun.';
const MEBIBYTE = 1024 * 1024;

let small: string;
/** Goes in three pieces. */
let large: string;
test.beforeAll(async ({ app }) => {
  [small, large] = await Promise.all([app.video('küçük.mp4', { id: 1, frames: 60 }), app.video('büyük.mp4', { id: 2, frames: 60 })]);
  // An empty box at the end of an MP4 means nothing to a player.
  const box = Buffer.alloc(18 * MEBIBYTE);
  box.writeUInt32BE(box.length);
  box.write('free', 4, 'latin1');
  await appendFile(large, box);
});

/** Lets the test decide what happens to every piece that is sent. */
async function watchPieces(page: Page, handle: (route: Route, piece: number) => Promise<void>): Promise<void> {
  let piece = 0;
  await page.route('**/api/uploads/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    piece += 1;
    await handle(route, piece);
  });
}

/** Holds back all pieces until it is opened. */
async function holdPieces(page: Page): Promise<() => void> {
  const { open, opened } = door();
  await watchPieces(page, async (route) => {
    await opened;
    await route.continue();
  });
  return open;
}

/** The file as the server stored it. */
async function storedCopy(app: App, projectId: string): Promise<Buffer> {
  const { assets } = await app.openProject(projectId);
  return readFile(path.join(app.folder, 'data/projects', projectId, 'media', assets[0]!.id, 'original'));
}

test('an upload goes on where the connection broke @phone', async ({ page, app }) => {
  const content = await readFile(large);
  const outcomes: string[] = [];
  await watchPieces(page, async (route, piece) => {
    const offset = Number(route.request().headers()['upload-offset']) / MEBIBYTE;
    const isLost = piece === 2 || piece === 3;
    outcomes.push(`${offset} ${isLost ? 'lost' : 'sent'}`);
    // The second attempt arrives, only its answer gets lost. Safari does not tell Playwright what is in it.
    if (piece === 3) await route.fetch({ postData: content.subarray(8 * MEBIBYTE, 16 * MEBIBYTE) });
    await (isLost ? route.abort('connectionreset') : route.continue());
  });
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [large]);
  const projectId = await projectOf(page);
  await expect(page.getByText('Bağlantı bekleniyor')).toBeVisible();
  await expect.poll(async () => (await app.openProject(projectId)).assets.map(({ status }) => status), { timeout: 60_000 }).toEqual(['ready']);
  expect(outcomes).toEqual(['0 sent', '8 lost', '8 lost', '16 sent']);
  expect((await storedCopy(app, projectId)).equals(content)).toBe(true);
});

test('uploads go on from page to page, and the browser asks before it closes them @phone', async ({ page, app }) => {
  const release = await holdPieces(page);
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [small]);
  await projectOf(page);
  await expect(page.getByRole('progressbar', { name: 'küçük.mp4 yükleniyor' })).toBeVisible();

  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();

  await press(page.getByRole('link', { name: 'Kendim kurgulayacağım' }));
  await page.waitForURL(/\/edit$/);
  release();
  await add(page, 'küçük.mp4');
  await expect(clipsOf(page, 'küçük.mp4')).toBeVisible();
  const projectId = await projectOf(page);
  await expect.poll(() => app.outline(projectId)).toEqual([['küçük.mp4 0+60 (0)']]);
});

test('the film waits for its files, and can be stopped until then @phone', async ({ page, app }) => {
  app.claude.script = { turn: simple };
  const release = await holdPieces(page);
  await page.goto('/');
  const wish = page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' });
  await wish.fill(WISH);

  await test.step('a reload keeps what was written', async () => {
    await page.reload();
    await expect(wish).toHaveValue(WISH);
  });

  await test.step('what would not arrive any more cannot be written', async () => {
    const creating = door();
    await page.route('**/api/projects', async (route) => {
      await creating.opened;
      await route.continue();
    });
    await choose(button(page, 'Videoyu hazırla'), [small]);
    await expect(wish).not.toBeEditable();
    await expect(page.getByLabel('Süre')).toBeDisabled();
    creating.open();
  });

  const projectId = await projectOf(page);
  const waiting = page.getByText('Yüklemeler bitince başlayacak');
  await expect(waiting).toBeVisible();
  await press(button(page, 'Vazgeç'));
  await expect(waiting).toBeHidden();
  await expect(wish).toHaveValue(WISH);
  await press(button(page, 'Videoyu hazırla'));
  await expect(waiting).toBeVisible();
  expect(await fetch(`${app.url}/api/projects/${projectId}/edits`).then((response) => response.json())).toMatchObject({ edits: [] });

  release();
  await expect(activity(page)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Yalın' })).toBeVisible({ timeout: 90_000 });
  // The next video begins with an empty field.
  await page.goto('/');
  await expect(wish).toHaveValue('');
});

test('says what is wrong with a file and works with the others @phone', async ({ page, app }) => {
  const broken = path.join(app.folder, 'bozuk.mp4');
  const empty = path.join(app.folder, 'boş.mov');
  const sound = path.join(app.folder, 'ses.wav');
  await Promise.all([writeFile(broken, 'Bu bir video değil.'), writeFile(empty, ''), writeFile(sound, wav(1, tone(440, 0.3)))]);
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), [broken, empty, sound, small]);
  const projectId = await projectOf(page);
  const footage = page.getByRole('region', { name: 'Çekimler' });
  await expect(footage.getByText('Bu dosya açılamadı. Dosya bozuk olabilir veya biçimi desteklenmiyor.')).toBeVisible();
  await expect(footage.getByText('Dosya boş.')).toBeVisible();
  await expect
    .poll(async () => (await app.openProject(projectId)).assets.map(({ name, status }) => `${name} ${status}`).toSorted())
    .toEqual(['bozuk.mp4 failed', 'küçük.mp4 ready', 'ses.wav ready']);

  await press(button(page, 'bozuk.mp4: sil'));
  await press(button(page, 'boş.mov: yüklemeyi iptal et'));
  await expect(footage.getByRole('alert')).toHaveCount(0);
  await expect(footage.getByRole('listitem')).toHaveCount(2);
});
