import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import { follow, readFilm, stop } from '../../src/chat/film.ts';
import { claimDataFolder } from '../../src/server/claim.ts';
import { answer, direct, failed, film, makeClips, MINUTE, ONE_SHOT, start, TWO_SHOTS, untilDirecting } from '../support/chat.ts';
import { temporaryDirectory } from '../support/media.ts';

let root: string;
let remove: () => Promise<void>;
let clips: string;
let count = 0;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('commands'));
  clips = await makeClips(path.join(root, 'clips'));
});
afterAll(() => remove());

beforeEach(async () => {
  // A film of its own for every test.
  const home = path.join(root, String((count += 1)));
  await mkdir(home);
  vi.stubEnv('DATA_DIR', path.join(home, 'data'));
  vi.stubEnv('RENDER_BROWSER_EXECUTABLE', installedHeadlessShell() ?? '');
});
afterEach(async () => {
  if ((await readFilm())?.status === 'working') await stop();
  vi.unstubAllEnvs();
});

describe('a film that is being made', () => {
  it('can be stopped, and goes on where it was', { timeout: 2 * MINUTE }, async () => {
    await start(path.join(clips, 'bir.mp4'), path.join(clips, 'iki.mp4'));
    expect(await failed(['start', '--wish', 'Bir film daha.', clips])).toMatch(/^A film is still being made\./);
    await direct(TWO_SHOTS);
    const { questions: [open] } = await untilDirecting();
    expect(await film(['stop'])).toBe('Stopped. Go on with: node scripts/film.ts retry\n');
    expect(await film(['next'])).toMatch(/^The film could not be made: Durduruldu\.\n/);
    expect(await failed(['stop'])).toBe('No film is being made.\n');
    expect(await failed(['answer', String(open!.number)], '{}')).toBe('No film is being made, so nobody waits for an answer.\n');
    await film(['retry']);
    expect((await untilDirecting()).questions).toMatchObject([{ number: open!.number }]);
  });

  it('is only made once, however many commands look at it', { timeout: 2 * MINUTE }, async () => {
    await start(path.join(clips, 'bir.mp4'));
    const { questions: [open], pid } = await untilDirecting();
    process.kill(pid!, 'SIGKILL');
    await answer(open!, [ONE_SHOT]);
    const states = await Promise.all([follow(MINUTE), follow(MINUTE), follow(MINUTE)]);
    expect(states.map(({ status, starts, questions }) => [status, starts, questions.length])).toEqual(Array(3).fill(['working', 2, 1]));
    expect(new Set(states.map((state) => state.pid)).size).toBe(1);
  });
});

describe('a film that cannot be started', () => {
  it('says what is missing', async () => {
    expect(await failed([])).toMatch(/^node scripts\/film\.ts start --wish/);
    expect(await failed(['next'])).toBe('No film was started yet.\n');
    expect(await failed(['retry'])).toBe('No film was started yet.\n');
    expect(await failed(['change', '--wish', 'Kısalt.'])).toBe('No film was finished yet, so none can be changed. Use start with the whole wish.\n');
    expect(await failed(['start', clips])).toMatch(/^Say with --wish/);
    const wrong = (...args: string[]) => failed(['start', '--wish', 'Bir film.', ...args]);
    expect(await wrong()).toMatch(/^Name the videos and photos/);
    expect(await wrong('yok.mp4')).toMatch(/^There is no .*yok\.mp4\n$/);
    expect(await wrong(path.join(clips, 'liste.txt'))).toMatch(/is no video, photo or sound\n$/);
    expect(await wrong('--aspect', '3:7', clips)).toMatch(/^--aspect: /);
    expect(await wrong('--music', 'loud', clips)).toBe('--music is on or off.\n');
    expect(await readFilm()).toBeNull();
  });

  it('says so when there is nothing in the footage', async () => {
    const broken = path.join(root, 'bozuk.mp4');
    await writeFile(broken, 'This is not a video.');
    await start(broken);
    expect(await film(['next'])).toMatch(/^The film could not be made: /);
  });

  it('leaves a folder alone that another server works in', async () => {
    expect(await claimDataFolder({ beat: 50 })).toBe(true);
    await start(path.join(clips, 'bir.mp4'));
    expect(await film(['next'])).toMatch(/^The film could not be made: Veri klasörünü başka bir sunucu kullanıyor\./);
  });
});
