import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { change, FINISH, simple } from '../support/film.ts';
import { FOLDER } from '../support/google.ts';
import { readFrames } from '../support/media.ts';
import { activity, button, download, expect, press, projectOf, range, test } from './app.ts';

/** Footage from Google Drive: behind shared links, and from a connected account. */

const VIDEO = 'video/mp4';
let sea: Buffer;
let harbour: Buffer;

test.beforeAll(async ({ app }) => {
  [sea, harbour] = await Promise.all([
    readFile(await app.video('deniz.mp4', { id: 4, frames: 60 })),
    readFile(await app.video('liman.mp4', { id: 5, frames: 60 })),
  ]);
});
test.beforeEach(({ app }) => {
  app.google.files.clear();
  app.google.requests.length = 0;
  app.google.consent.action = 'allow';
});

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Google Drive' });
const file = (page: Page, name: string) => dialog(page).getByRole('checkbox', { name, exact: true });
const inDialog = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const wish = (page: Page) => page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' });
const tiles = (page: Page) => page.locator('[data-asset]');
const linkTo = (folder: { id: string }) => `https://drive.google.com/drive/folders/${folder.id}?usp=sharing`;

test('a link and a wish in one text are enough for a film @phone @webkit', async ({ page, app }) => {
  const folder = app.google.add({ name: 'Kaş', mimeType: FOLDER, isPublic: true });
  app.google.add({ name: 'deniz.mp4', mimeType: VIDEO, content: sea, parent: folder.id });
  app.google.add({ name: 'notlar', mimeType: 'application/vnd.google-apps.document', parent: folder.id });
  app.claude.script = { turn: simple };

  await page.goto('/');
  await wish(page).fill(`${linkTo(folder)}\n\nBu klasörü kurgula`);
  await press(button(page, 'Videoyu hazırla'));
  await expect(file(page, 'deniz.mp4')).toBeChecked();
  await expect(dialog(page).getByText('notlar')).toHaveCount(0);
  await press(inDialog(page, 'Aktar ve videoyu hazırla'));

  await projectOf(page);
  await expect(activity(page)).toBeVisible();
  // The link has done its work.
  await expect(page.getByRole('region', { name: 'İsteğiniz' })).toContainText(/^İsteğinizBu klasörü kurgula$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Yalın' })).toBeVisible({ timeout: 90_000 });
  const { file: film } = await download(app, page.getByRole('link', { name: 'İndir' }));
  expect(await readFrames(film)).toEqual(range(4, 0, 30));

  await test.step('and a change can bring in more', async () => {
    const more = app.google.add({ name: 'Liman', mimeType: FOLDER, isPublic: true });
    app.google.add({ name: 'liman.mp4', mimeType: VIDEO, content: harbour, parent: more.id });
    app.claude.script = { turn: ({ number }) => (number === 1 ? [change({ action: 'set', id: 's1', fields: { source: 'V2' } })] : [FINISH]) };
    await page.getByRole('textbox', { name: 'Neyi değiştirelim?' }).fill(`Şunu göster: ${linkTo(more)}`);
    await press(button(page, 'Değiştir'));
    await expect(file(page, 'liman.mp4')).toBeChecked();
    await press(inDialog(page, 'Aktar ve değiştir'));
    await expect(page.getByRole('region', { name: 'İstediğiniz değişiklik' })).toContainText('Şunu göster:');
    await expect(activity(page)).toHaveCount(0, { timeout: 90_000 });
    const { file: changed } = await download(app, page.getByRole('link', { name: 'İndir' }));
    expect(await readFrames(changed)).toEqual(range(5, 0, 30));
  });

  // Drive is only ever read.
  expect(new Set(app.google.requests.map(({ method }) => method))).toEqual(new Set(['GET']));
});

test('files behind a link can be chosen one by one @phone', async ({ page, app }) => {
  const folder = app.google.add({ name: 'Kaş', mimeType: FOLDER, isPublic: true });
  app.google.add({ name: 'deniz.mp4', mimeType: VIDEO, content: sea, parent: folder.id });
  app.google.add({ name: 'liman.mp4', mimeType: VIDEO, content: harbour, parent: folder.id });
  app.google.add({ name: 'kapalı.mp4', mimeType: VIDEO, content: sea, parent: folder.id, canDownload: false });

  await page.goto('/');
  await press(button(page, 'Google Drive'));
  await dialog(page).getByRole('textbox', { name: 'Dosya veya klasör bağlantısı' }).fill(linkTo(folder));
  await press(inDialog(page, 'Videoları bul'));
  await expect(dialog(page).getByText(/^2 dosya, /)).toBeVisible();
  await expect(file(page, 'kapalı.mp4')).toBeDisabled();
  await press(file(page, 'deniz.mp4'));
  await expect(dialog(page).getByText(/^1 dosya, /)).toBeVisible();
  await press(inDialog(page, 'Seçilenleri aktar'));

  await projectOf(page);
  await expect(tiles(page)).toHaveCount(1);
  await expect(tiles(page)).toContainText('liman.mp4');
  // Nobody has said yet what is to be made of it.
  await expect(button(page, 'Videoyu hazırla')).toBeEnabled();
  await expect(activity(page)).toHaveCount(0);
});

test('a link that cannot be read is explained @phone', async ({ page, app }) => {
  const hidden = app.google.add({ name: 'gizli.mp4', mimeType: VIDEO, content: sea });
  await page.goto('/');
  await press(button(page, 'Google Drive'));
  const field = dialog(page).getByRole('textbox', { name: 'Dosya veya klasör bağlantısı' });
  await field.fill(`https://drive.google.com/file/d/${hidden.id}/view`);
  await press(inDialog(page, 'Videoları bul'));
  const alert = dialog(page).getByRole('alert');
  await expect(alert).toContainText('Bu bağlantıya erişilemiyor.');
  // What Google itself said.
  await expect(alert).toContainText(`Google: File not found: ${hidden.id}.`);
  await expect(inDialog(page, 'Seçilenleri aktar')).toBeDisabled();

  await field.fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await press(inDialog(page, 'Videoları bul'));
  await expect(alert).toContainText('Bu bir Google Drive dosya veya klasör bağlantısı değil.');
  await press(dialog(page).getByRole('button', { name: 'Kapat' }));
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL('/');
});

test('an account is connected, used and disconnected @phone @webkit', async ({ page, app }) => {
  const folder = app.google.add({ name: 'Tatil', mimeType: FOLDER });
  app.google.add({ name: 'deniz.mp4', mimeType: VIDEO, content: sea, parent: folder.id });
  app.google.add({ name: 'liman.mp4', mimeType: VIDEO, content: harbour });

  await page.goto('/');
  await press(button(page, 'Google Drive'));
  await press(dialog(page).getByText('Google hesabım'));

  await test.step('somebody says no first', async () => {
    app.google.consent.action = 'deny';
    const [popup] = await Promise.all([page.waitForEvent('popup'), press(inDialog(page, 'Google hesabını bağla'))]);
    await expect(popup.getByRole('heading', { name: 'Google hesabı bağlanamadı' })).toBeVisible();
    await expect(popup.getByText('İzin verilmedi.')).toBeVisible();
    app.google.consent.action = 'allow';
    // The window closes when it has worked.
    await Promise.all([popup.waitForEvent('close'), press(popup.getByRole('link', { name: 'Yeniden dene' }))]);
  });
  await expect(dialog(page).getByText('Deneme Kişisi')).toBeVisible();

  await press(inDialog(page, 'Drive’ım'));
  await expect(file(page, 'liman.mp4')).not.toBeChecked();
  await press(dialog(page).getByRole('button', { name: /^Tatil/ }));
  await press(file(page, 'deniz.mp4'));
  await press(inDialog(page, 'Seçilenleri aktar'));
  await projectOf(page);
  await expect(tiles(page)).toHaveCount(1);
  await expect(tiles(page)).toContainText('deniz.mp4');
  await expect(page.locator('[data-asset] img')).toBeVisible();

  await test.step('the account is remembered until it is disconnected', async () => {
    await press(button(page, 'Google Drive'));
    await press(dialog(page).getByText('Google hesabım'));
    await expect(dialog(page).getByText('Deneme Kişisi')).toBeVisible();
    expect(app.google.activeRefreshTokens).toBe(1);
    await press(inDialog(page, 'Bağlantıyı kes'));
    await expect(inDialog(page, 'Google hesabını bağla')).toBeVisible();
    // Google has forgotten it, too.
    expect(app.google.activeRefreshTokens).toBe(0);
  });
  // The page never gets to see a key.
  const cookies = await page.context().cookies();
  expect(cookies.every(({ httpOnly }) => httpOnly)).toBe(true);
});

test('signing in works without a window of its own', async ({ page, app }) => {
  await page.addInitScript(() => {
    window.open = () => null;
  });
  app.google.add({ name: 'liman.mp4', mimeType: VIDEO, content: harbour });
  await page.goto('/');
  await wish(page).fill('Limanı göster.');
  await press(button(page, 'Google Drive'));
  await press(dialog(page).getByText('Google hesabım'));
  await press(inDialog(page, 'Google hesabını bağla'));
  // To Google and back, and what was written is still there.
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL('/');
  await expect(wish(page)).toHaveValue('Limanı göster.');
  await press(button(page, 'Google Drive'));
  await press(dialog(page).getByText('Google hesabım'));
  await expect(dialog(page).getByText('Deneme Kişisi')).toBeVisible();
});
