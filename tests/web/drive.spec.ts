import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { sharp } from '../../src/server/sharp.ts';
import { Failure, FakeClaude } from '../support/claude.ts';
import { FakeGoogle, FOLDER, type FakeFile } from '../support/google.ts';
import { CODE, Site } from '../support/site.ts';
import { button, expect, press, projectOf, test as usual } from './page.ts';

/** Folders that somebody has shared in Google Drive, where the page comes from a site that asks Claude. */

const test = usual.extend<{ outside: { google: FakeGoogle; claude: FakeClaude; site: Site } }>({
  outside: async ({ phone, context }, provide) => {
    const google = new FakeGoogle();
    const claude = await FakeClaude.start({
      turn: () => {
        throw new Failure(402, 'billing_error', 'Your credit balance is too low.');
      },
    });
    claude.isNetlify = true;
    const site = await Site.start({ ...(await google.start()), GOOGLE_API_KEY: '', ...claude.env });
    Object.assign(phone, { isInClaude: false, site });
    const picture = await sharp({ create: { width: 220, height: 124, channels: 3, background: '#3a7' } }).jpeg().toBuffer();
    await context.route('https://lh3.googleusercontent.com/**', (route) => route.fulfill({ contentType: 'image/jpeg', body: picture }));
    await provide({ google, claude, site });
    await Promise.all([google.stop(), claude.stop()]);
    await site.stop();
  },
});

/** Makes the file of a video larger without changing what it shows. */
function padded(video: Buffer): Buffer {
  const box = Buffer.alloc(4_000_000);
  box.writeUInt32BE(box.length);
  box.write('free', 4);
  return Buffer.concat([video, box]);
}

const linkTo = ({ id }: FakeFile) => `https://drive.google.com/drive/folders/${id}?usp=sharing`;
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Google Drive' });
const modelOf = (page: Page) => page.getByRole('combobox', { name: 'Yapay zekâ' });

/** Opens the app as somebody does who has never used it before. */
async function enter(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Erişim kodu' }).fill(CODE);
  await press(button(page, 'Devam et'));
  await expect(button(page, 'Google Drive')).toBeVisible();
}

test('a film is asked for with nothing but a link and a wish', async ({ page, phone, problems, outside: { google, claude, site } }) => {
  const folder = google.add({ name: 'Köy gezisi', mimeType: FOLDER, isPublic: true });
  const inside = google.add({ name: 'Akşam', mimeType: FOLDER, parent: folder.id });
  const add = async (name: string, parent: FakeFile, footage: Parameters<typeof phone.video>[1]) =>
    google.add({ name, mimeType: 'video/mp4', parent: parent.id, content: padded(await readFile(await phone.video(name, footage))) });
  const first = await add('bir.mp4', folder, { id: 1, frames: 60 });
  await add('iki.mp4', inside, { id: 2, frames: 90 });
  await enter(page);
  await page.getByRole('textbox', { name: 'Nasıl bir video istiyorsunuz?' }).fill(`${linkTo(folder)} Kısa bir film olsun.`);
  await press(button(page, 'Videoyu hazırla'));

  const dialog = dialogOf(page);
  await expect(dialog.getByText('2 dosyanın tümü')).toBeVisible();
  await expect(dialog.getByText(/^Akşam \/ /)).toBeVisible();
  await expect.poll(() => dialog.locator('img').evaluateAll((pictures) => pictures.map((picture) => (picture as HTMLImageElement).naturalWidth))).toEqual([220, 220]);
  await expect(dialog.getByText(/^2 dosya, /)).toBeVisible();

  // The connection breaks in the middle of one of them.
  google.faults = [{ path: `/download?id=${first.id}`, method: 'GET', times: 1, dropAfter: 2_000_000 }];
  await press(dialog.getByRole('button', { name: 'Aktar ve videoyu hazırla' }));
  await projectOf(page);
  await expect(page.getByRole('heading', { name: 'Video tamamlanamadı' })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('Claude için ayrılan bakiye bitti.')).toBeVisible();

  // The cheaper model goes on with what the best one has seen, and is remembered.
  expect(new Set(claude.wanted.map(({ model }) => model))).toEqual(new Set(['claude-opus-5-6']));
  const watched = claude.questions.length;
  await modelOf(page).selectOption('Ekonomik');
  await press(button(page, 'Yeniden dene'));
  await expect.poll(() => claude.wanted.at(-1)!.model).toBe('claude-haiku-5-5');
  await expect(page.getByText('Claude için ayrılan bakiye bitti.')).toBeVisible({ timeout: 30_000 });
  expect(claude.questions).toHaveLength(watched);
  await page.reload();
  await expect(modelOf(page)).toHaveValue('claude-thrifty');

  // Claude knows both, and the wish has lost its link.
  expect(claude.turns).toHaveLength(2);
  const { text } = claude.turns[0]!;
  for (const part of ['bir.mp4', 'iki.mp4', 'Kısa bir film olsun.']) expect(text).toContain(part);
  expect(text).not.toContain('drive.google.com');
  // The files came through the site, because Google gives them to no other page, and it has only been asked to read.
  expect(google.requests.filter(({ method, headers }) => headers.origin || !['GET', 'HEAD'].includes(method))).toEqual([]);
  const ranges = google.requests.filter(({ method, query }) => method === 'GET' && query.id === first.id).map(({ headers }) => headers.range);
  expect(ranges).toEqual([expect.stringMatching(/^bytes=0-/), expect.stringMatching(/^bytes=/)]);
  expect(site.requests.filter((request) => request.includes('/drive/')).every((request) => request.startsWith('GET /claude/drive/v3/files'))).toBe(true);
  // Browsers report the locked door, pictures that the site has never seen, and the connection that broke.
  const usually = /401 \(Unauthorized\)|409 \(Conflict\)|ERR_INCOMPLETE_CHUNKED_ENCODING|Connection terminated unexpectedly|network connection was lost/;
  expect(problems.splice(0).filter((problem) => !usually.test(problem))).toEqual([]);
});

test('files that did not come are asked for again all at once', async ({ page, phone, problems, outside: { google } }) => {
  const folder = google.add({ name: 'Köy gezisi', mimeType: FOLDER, isPublic: true });
  for (const [index, name] of ['bir.mp4', 'iki.mp4'].entries()) {
    google.add({ name, mimeType: 'video/mp4', parent: folder.id, content: await readFile(await phone.video(name, { id: index + 1, frames: 60 })) });
  }
  google.faults = [{ path: '/download', method: 'GET', times: 2, reason: 'page' }];
  await enter(page);
  await press(button(page, 'Google Drive'));
  const dialog = dialogOf(page);
  await dialog.getByRole('textbox', { name: 'Dosya veya klasör bağlantısı' }).fill(linkTo(folder));
  await press(dialog.getByRole('button', { name: 'Videoları bul' }));
  await expect(dialog.getByText(/^Aylık bütçe [\d,]+ GB daha almaya yeter$/)).toBeVisible();
  await press(dialog.getByRole('button', { name: 'Seçilenleri aktar' }));

  await expect(page.getByText('2 dosya eklenemedi')).toBeVisible();
  await expect(page.getByText(/Google indirmeyi geçici olarak durdurmuş/)).toHaveCount(2);
  await press(button(page, 'Hepsini yeniden dene'));
  await expect(page.locator('[data-asset]').getByText('0:02')).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByText('2 dosya eklenemedi')).toHaveCount(0);
  expect(problems.splice(0).filter((problem) => !/40[13] \((Unauthorized|Forbidden)\)/.test(problem))).toEqual([]);
});

test('says what is wrong with a link, and takes everything from a large folder', async ({ page, problems, outside: { google } }) => {
  const secret = google.add({ name: 'Özel', mimeType: FOLDER });
  const large = google.add({ name: 'Düğün', mimeType: FOLDER, isPublic: true });
  for (let index = 1; index <= 34; index += 1) google.add({ name: `IMG_${index}.MOV`, mimeType: 'video/quicktime', parent: large.id, content: Buffer.alloc(1000 * index, 1) });
  await enter(page);
  await press(button(page, 'Google Drive'));
  const dialog = dialogOf(page);
  const look = async (folder: FakeFile) => {
    await dialog.getByRole('textbox', { name: 'Dosya veya klasör bağlantısı' }).fill(linkTo(folder));
    await press(dialog.getByRole('button', { name: 'Videoları bul' }));
  };
  await expect(dialog.getByText('Google hesabım')).toHaveCount(0);
  await look(secret);
  await expect(dialog.getByText(/Dosya silinmiş veya “Bağlantıya sahip olan herkes” ile paylaşılmamış olabilir/)).toBeVisible();

  await look(large);
  await expect(dialog.getByText('34 dosyanın tümü')).toBeVisible();
  await expect(dialog.getByText(/^34 dosya, /)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Seçilenleri aktar' })).toBeEnabled();
  expect(problems.splice(0).filter((problem) => !/40[14] \((Unauthorized|Not Found)\)/.test(problem))).toEqual([]);
});
