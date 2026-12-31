import { expect, type CDPSession, type Locator, type Page } from '@playwright/test';
import { formatTimecode } from '../../src/core/time.ts';
import { button, choose, isPhone, press, projectOf } from './page.ts';

/** Working on the timeline. */

/** Begins a video that somebody edits without the AI. */
export async function openTimeline(page: Page, footage: string[]): Promise<string> {
  await page.goto('/');
  await choose(button(page, 'Dosya seç'), footage);
  const projectId = await projectOf(page);
  await press(page.getByRole('link', { name: 'Kendim kurgulayacağım' }));
  await page.waitForURL(/\/edit$/);
  return projectId;
}

/** Chooses a clip. Below a finger the handle of a chosen neighbour may lie above it, which makes no difference. */
export async function pick(clip: Locator): Promise<void> {
  if (await isPhone(clip.page())) await clip.tap({ force: true });
  else await clip.click();
  await expect(clip).toHaveAttribute('aria-pressed', 'true');
}

/** Leaves the tools of the chosen clip, where a phone shows them instead of those for the whole video. */
export async function deselect(page: Page): Promise<void> {
  if (await isPhone(page)) await press(button(page, 'Seçimi kaldır'));
  else await page.keyboard.press('Escape');
  await expect(page.locator('[data-clip][aria-pressed="true"]')).toHaveCount(0);
}

/** Puts pictures behind the others, and sound where the playhead is. What was added is chosen. */
export async function add(page: Page, name: string): Promise<void> {
  const count = await clipsOf(page).count();
  if (await isPhone(page)) {
    if ((await page.locator('[data-clip][aria-pressed="true"]').count()) > 0) await deselect(page);
    await press(button(page, 'Medya'));
  }
  await press(button(page, `${name}: timeline’a ekle`));
  await expect(clipsOf(page)).toHaveCount(count + 1);
}

export const clipsOf = (page: Page, name?: string): Locator => {
  const clips = page.locator('[data-clip]');
  return name === undefined ? clips : clips.filter({ hasText: name });
};

export const handleOf = (clip: Locator, edge: 'start' | 'end'): Locator => clip.locator(`[data-handle="${edge}"]`);

/** Pixels per second on a phone, where the scale does not depend on the length. */
const PHONE_SCALE = 60;

/** Moves the playhead: a phone scrolls the timeline below it, a keyboard goes there step by step. */
export async function goTo(page: Page, frame: number, fps = 30): Promise<void> {
  const timecode = page.getByTestId('timecode');
  if (await isPhone(page)) {
    // It may still be rolling after a finger has pushed it.
    await expect(async () => {
      await page.getByTestId('timeline').evaluate((node, left) => node.scrollTo({ left }), (frame / fps) * PHONE_SCALE);
      await expect(timecode).toHaveText(formatTimecode(frame, fps), { timeout: 2000 });
    }).toPass({ timeout: 15_000 });
    return;
  }
  await page.keyboard.press('Home');
  for (let second = 0; second < Math.floor(frame / fps); second += 1) await page.keyboard.press('Shift+ArrowRight');
  for (let step = 0; step < frame % fps; step += 1) await page.keyboard.press('ArrowRight');
  await expect(timecode).toHaveText(formatTimecode(frame, fps));
}

export async function middleOf(target: Locator): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drags with the mouse. `before` runs while it is still held down. */
export async function drag(page: Page, target: Locator, by: { x?: number; y?: number }, before?: () => Promise<void>): Promise<void> {
  const from = await middleOf(target);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (by.x ?? 0), from.y + (by.y ?? 0), { steps: 12 });
  await before?.();
  await page.mouse.up();
}

/** A finger on the glass, which the browser takes for a real one. */
export class Finger {
  readonly #session: CDPSession;
  #at = { x: 0, y: 0 };

  private constructor(session: CDPSession) {
    this.#session = session;
  }

  static async on(page: Page): Promise<Finger> {
    return new Finger(await page.context().newCDPSession(page));
  }

  async down(target: Locator): Promise<void> {
    this.#at = await middleOf(target);
    await this.#send('touchStart');
  }

  async move(by: { x?: number; y?: number }, steps = 12): Promise<void> {
    for (let step = 0; step < steps; step += 1) {
      this.#at = { x: this.#at.x + (by.x ?? 0) / steps, y: this.#at.y + (by.y ?? 0) / steps };
      await this.#send('touchMove');
    }
  }

  async up(): Promise<void> {
    await this.#session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  async #send(type: 'touchStart' | 'touchMove'): Promise<void> {
    await this.#session.send('Input.dispatchTouchEvent', { type, touchPoints: [this.#at] });
  }
}
