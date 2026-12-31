import type { Page } from '@playwright/test';
import { button, expect, press, test, type App } from './app.ts';
import { add, clipsOf, deselect, openTimeline, pick } from '../support/studio.ts';

/** Nothing that somebody did on the timeline gets lost, whatever happens to the page, the connection or the server. */

let footage: string[];
test.beforeAll(async ({ app }) => {
  footage = await Promise.all([app.video('bir.mp4', { id: 1, frames: 90 }), app.video('iki.mp4', { id: 2, frames: 60 })]);
});

const BOTH = [['bir.mp4 0+90 (0)', 'iki.mp4 90+60 (0)']];
const SECOND = [['iki.mp4 0+60 (0)']];
const FIRST = [['bir.mp4 0+90 (0)']];

async function openBoth(page: Page, app: App): Promise<string> {
  const projectId = await openTimeline(page, footage);
  await add(page, 'bir.mp4');
  await add(page, 'iki.mp4');
  await expect.poll(() => app.outline(projectId)).toEqual(BOTH);
  await deselect(page);
  return projectId;
}

async function removeClip(page: Page, name: string): Promise<void> {
  await pick(clipsOf(page, name));
  await press(button(page, 'Klibi sil'));
  await expect(clipsOf(page, name)).toHaveCount(0);
}

const stateOf = (page: Page) => page.getByTestId('save-state');

test('a change survives leaving the page at once @phone', async ({ page, app }) => {
  const projectId = await openBoth(page, app);
  await removeClip(page, 'bir.mp4');
  await page.reload();
  await expect(clipsOf(page)).toHaveCount(1);
  expect(await app.outline(projectId)).toEqual(SECOND);

  await press(button(page, 'Yazı ekle'));
  await page.keyboard.type('Denize indik');
  // The field is still being written in.
  await page.goto('/');
  await expect.poll(async () => (await app.outline(projectId)).flat().some((clip) => clip.startsWith('Denize indik'))).toBe(true);
});

test('two windows do not overwrite each other', async ({ page, context, app }) => {
  const projectId = await openBoth(page, app);
  const other = await context.newPage();
  await other.goto(`/projects/${projectId}/edit`);
  await expect(clipsOf(other)).toHaveCount(2);
  const dialogIn = (window: Page) => window.getByRole('dialog', { name: 'Proje başka bir yerde değişti' });

  await test.step('my version becomes a project of its own', async () => {
    await removeClip(page, 'bir.mp4');
    await expect.poll(() => app.outline(projectId)).toEqual(SECOND);
    await removeClip(other, 'iki.mp4');
    await expect(dialogIn(other)).toBeVisible();
    expect(await app.outline(projectId)).toEqual(SECOND);
    await press(button(other, 'Benimkini ayrı proje olarak kaydet'));
    await other.waitForURL((url) => url.pathname.endsWith('/edit') && !url.pathname.includes(projectId));
    await expect(clipsOf(other, 'bir.mp4')).toHaveCount(1);
    await expect(clipsOf(other)).toHaveCount(1);
    const copyId = /\/projects\/([^/]+)/.exec(other.url())![1]!;
    expect(await app.outline(copyId)).toEqual(FIRST);
    expect(await app.outline(projectId)).toEqual(SECOND);
    // It is a project like any other.
    await press(clipsOf(other, 'bir.mp4'));
    await press(button(other, 'Klibi çoğalt'));
    await expect.poll(() => app.outline(copyId)).toEqual([['bir.mp4 0+90 (0)', 'bir.mp4 90+90 (0)']]);
  });

  await test.step('or gives way to the other one', async () => {
    await other.goto(`/projects/${projectId}/edit`);
    await expect(clipsOf(other)).toHaveCount(1);
    await press(button(page, 'Geri al'));
    await expect.poll(() => app.outline(projectId)).toEqual(BOTH);
    await removeClip(other, 'iki.mp4');
    await expect(dialogIn(other)).toBeVisible();
    await press(button(other, 'Diğer sürümü aç'));
    await expect(dialogIn(other)).toBeHidden();
    await expect(clipsOf(other)).toHaveCount(2);
    await expect(stateOf(other)).toHaveAttribute('data-state', 'saved');
    expect(await app.outline(projectId)).toEqual(BOTH);
    // What was done here is only one step back, and from here on it is saved again.
    await press(button(other, 'Geri al'));
    await expect.poll(() => app.outline(projectId)).toEqual([]);
    await press(button(other, 'Yinele'));
    await removeClip(other, 'iki.mp4');
    await expect.poll(() => app.outline(projectId)).toEqual(FIRST);
  });

  await test.step('a window without changes takes over the newer version', async () => {
    await expect(clipsOf(page)).toHaveCount(2);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(clipsOf(page)).toHaveCount(1);
    await expect(dialogIn(page)).toBeHidden();
  });

  await test.step('a new name from elsewhere is no reason to ask', async () => {
    const body = JSON.stringify({ name: 'Deniz kıyısı' });
    expect((await fetch(`${app.url}/api/projects/${projectId}`, { method: 'PATCH', body })).ok).toBe(true);
    await pick(clipsOf(page, 'bir.mp4'));
    await press(button(page, 'Klibi çoğalt'));
    await expect.poll(() => app.outline(projectId)).toEqual([['bir.mp4 0+90 (0)', 'bir.mp4 90+90 (0)']]);
    await expect(page.getByRole('textbox', { name: 'Videonun adı' })).toHaveValue('Deniz kıyısı');
    await expect(dialogIn(page)).toBeHidden();
    await press(button(page, 'Geri al'));
    await expect.poll(() => app.outline(projectId)).toEqual(FIRST);
  });

  await test.step('and says when the project is gone', async () => {
    expect((await fetch(`${app.url}/api/projects/${projectId}`, { method: 'DELETE' })).ok).toBe(true);
    await removeClip(page, 'bir.mp4');
    const dialog = page.getByRole('dialog', { name: 'Bu proje silinmiş' });
    await expect(dialog).toBeVisible();
    await press(dialog.getByRole('button', { name: 'Videolarınıza dönün' }));
    await expect(page).toHaveURL(`${app.url}/`);
  });
});

test('goes on without a connection and saves once there is one @phone', async ({ page, context, app }) => {
  const projectId = await openBoth(page, app);
  await context.setOffline(true);
  await removeClip(page, 'bir.mp4');
  await expect(stateOf(page)).toHaveAttribute('data-state', 'retrying');
  await press(button(page, 'Geri al'));
  await removeClip(page, 'iki.mp4');
  expect(await app.outline(projectId)).toEqual(BOTH);

  await test.step('leaving would lose it, so the browser asks', async () => {
    const asked = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await asked;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
    await expect(clipsOf(page)).toHaveCount(1);
  });

  await context.setOffline(false);
  await expect(stateOf(page)).toHaveAttribute('data-state', 'saved');
  expect(await app.outline(projectId)).toEqual(FIRST);
});

test('what could not be saved waits in the browser @phone', async ({ page, app }) => {
  const projectId = await openBoth(page, app);
  const dialog = page.getByRole('dialog', { name: 'Proje başka bir yerde değişti' });
  /** Changes something while there is no server, and leaves the page before there is one again. */
  const changeInVain = async (change: () => Promise<void>) => {
    await app.stopServer('SIGKILL');
    await change();
    await expect(stateOf(page)).toHaveAttribute('data-state', 'retrying');
    await page.goto('about:blank');
    await app.startServer();
  };

  await test.step('until the timeline is opened again', async () => {
    await changeInVain(() => removeClip(page, 'bir.mp4'));
    expect(await app.outline(projectId)).toEqual(BOTH);
    await page.goto(`/projects/${projectId}/edit`);
    await expect(clipsOf(page)).toHaveCount(1);
    await expect.poll(() => app.outline(projectId)).toEqual(SECOND);
    await expect(stateOf(page)).toHaveAttribute('data-state', 'saved');
  });

  const TWICE = [['iki.mp4 0+60 (0)', 'iki.mp4 60+60 (0)']];
  await test.step('or the page of the film', async () => {
    await changeInVain(async () => {
      await pick(clipsOf(page, 'iki.mp4'));
      await press(button(page, 'Klibi çoğalt'));
      await expect(clipsOf(page)).toHaveCount(2);
    });
    expect(await app.outline(projectId)).toEqual(SECOND);
    await page.goto(`/projects/${projectId}`);
    await expect.poll(() => app.outline(projectId)).toEqual(TWICE);
  });

  await test.step('and does not replace what was saved since', async () => {
    await page.goto(`/projects/${projectId}/edit`);
    await expect(clipsOf(page)).toHaveCount(2);
    await changeInVain(async () => {
      await pick(clipsOf(page).first());
      await press(button(page, 'Klibi sil'));
      await expect(clipsOf(page)).toHaveCount(1);
    });
    await app.change(projectId, (document) => ({ ...document, settings: { ...document.settings, aspect: '1:1' } }));
    await page.goto(`/projects/${projectId}/edit`);
    await expect(dialog).toBeVisible();
    expect(await app.outline(projectId)).toEqual(TWICE);
    await press(button(page, 'Diğer sürümü aç'));
    await expect(clipsOf(page)).toHaveCount(2);
    // It has been decided, so nobody asks again.
    await page.reload();
    await expect(clipsOf(page)).toHaveCount(2);
    await expect(dialog).toBeHidden();
  });
});

test('survives a server that dies', async ({ page, app }) => {
  const projectId = await openBoth(page, app);
  await app.stopServer('SIGKILL');
  await removeClip(page, 'bir.mp4');
  await expect(stateOf(page)).toHaveAttribute('data-state', 'retrying');
  await app.startServer();
  await expect(stateOf(page)).toHaveAttribute('data-state', 'saved', { timeout: 40_000 });
  expect(await app.outline(projectId)).toEqual(SECOND);
});
