import { readFile } from 'node:fs/promises';
import { DEFAULT_CAPTION_STYLE, type CaptionLine } from '../../src/core/document.ts';
import { tone } from '../support/media.ts';
import { button, download, expect, isPhone, press, previewOf, test } from './app.ts';
import { add, clipsOf, deselect, goTo, openTimeline } from '../support/studio.ts';

/** Captions that the computer wrote, corrected by a person. */

let footage: string[];
test.beforeAll(async ({ app }) => {
  footage = await Promise.all([
    app.video('bir.mp4', { id: 1, frames: 90, sound: tone(300, 0.3) }),
    app.video('iki.mp4', { id: 2, frames: 60, sound: tone(700, 0.3) }),
  ]);
});

const BOTH = [['bir.mp4 0+90 (0)', 'iki.mp4 90+60 (0)']];

test('captions follow the cut and can be corrected @phone', async ({ page, app }) => {
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await deselect(page);
  await expect.poll(() => app.outline(projectId)).toEqual(BOTH);
  await app.change(projectId, (document, assets) => {
    const line = (id: string, name: string, text: string, times: number[]): CaptionLine => ({
      ...{ id, text, times, assetId: assets.find((asset) => asset.name === name)!.id },
      ...{ start: times[0]!, end: times.at(-1)! },
    });
    const lines = [
      line('caption1', 'bir.mp4', 'Denize vardık nihayet', [0.2, 0.6, 0.6, 1, 1, 1.4]),
      line('caption2', 'bir.mp4', 'Hava çok güzel', [2, 2.2, 2.2, 2.4, 2.4, 2.8]),
      line('caption3', 'iki.mp4', 'Dönüyoruz artık', [0.4, 1, 1, 1.5]),
    ];
    return { ...document, captions: { hidden: false, style: DEFAULT_CAPTION_STYLE, lines } };
  });
  await page.reload();
  await expect(clipsOf(page)).toHaveCount(2);
  const phone = await isPhone(page);
  const openCaptions = () => press(phone ? button(page, 'Altyazı') : page.getByText('Altyazı', { exact: true }));
  const caption = (text: string) => previewOf(page).getByText(text, { exact: true });

  await test.step('they appear when they are spoken', async () => {
    await goTo(page, 20);
    await expect(caption('Denize vardık nihayet')).toBeVisible();
    await goTo(page, 110);
    await expect(caption('Dönüyoruz artık')).toBeVisible();
    await expect(caption('Denize vardık nihayet')).toBeHidden();
  });

  await test.step('words that are cut out leave the caption', async () => {
    await goTo(page, 18);
    await press(clipsOf(page, 'bir.mp4'));
    await press(button(page, 'Çizginin öncesini sil'));
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+72 (18)', 'iki.mp4 72+60 (0)']]);
    await deselect(page);
    await goTo(page, 5);
    await expect(caption('vardık nihayet')).toBeVisible();
    await press(button(page, 'Geri al'));
    await expect.poll(() => app.outline(projectId)).toEqual(BOTH);
  });

  await openCaptions();
  const rows = page.getByRole('textbox', { name: /altyazısı$/ });
  await test.step('a sentence is corrected', async () => {
    await expect(rows).toHaveCount(3);
    await rows.first().fill('Nihayet denize vardık');
    // What is being written can be seen at once.
    await expect(caption('Nihayet denize vardık')).toBeVisible();
    await rows.first().press('Enter');
    await expect.poll(async () => (await app.documentOf(projectId)).captions?.lines[0]?.text).toBe('Nihayet denize vardık');
  });

  await test.step('a sentence is taken out', async () => {
    await press(button(page, 'Hava çok güzel: satırı sil'));
    await expect(rows).toHaveCount(2);
  });

  await test.step('they can be had as a file', async () => {
    const { file, name } = await download(app, button(page, 'SRT olarak indir'));
    expect(name).toBe('Yeni video.srt');
    const text = await readFile(file, 'utf8');
    // The first one ends a moment after its last two words, which are still heard where they were.
    expect(text.replaceAll('\r\n', '\n').trim()).toBe(
      '1\n00:00:00,000 --> 00:00:01,400\nNihayet denize vardık\n\n2\n00:00:03,400 --> 00:00:04,900\nDönüyoruz artık',
    );
  });

  await test.step('and hidden', async () => {
    await press(button(page, '0:03 anına git'));
    await expect(caption('Dönüyoruz artık')).toBeVisible();
    await press(page.getByText('Altyazıları göster'));
    await expect(caption('Dönüyoruz artık')).toBeHidden();
    await expect.poll(async () => (await app.documentOf(projectId)).captions?.hidden).toBe(true);
  });

  await test.step('it says why nothing can be recognised here', async () => {
    await press(button(page, 'Eksik konuşmaları ekle'));
    await expect(page.getByText('Bu sunucuda konuşma tanıma kapalı. SPEECH_MODEL ayarıyla açılabilir.')).toBeVisible();
  });
});
