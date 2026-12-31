import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import { readFilm, stop } from '../../src/chat/film.ts';
import { answer, direct, failed, film, makeClips, MINUTE, start, TWO_SHOTS, untilDirecting } from '../support/chat.ts';
import { change, FINISH } from '../support/film.ts';
import { readFrames, temporaryDirectory } from '../support/media.ts';

/** A film from the first file to the MP4, and a change of it, with nothing but the command. */

let clips: string;
let data: string;
let remove: () => Promise<void>;

beforeAll(async () => {
  let root: string;
  ({ directory: root, remove } = await temporaryDirectory('chat'));
  data = path.join(root, 'data');
  vi.stubEnv('DATA_DIR', data);
  vi.stubEnv('RENDER_BROWSER_EXECUTABLE', installedHeadlessShell() ?? '');
  clips = await makeClips(path.join(root, 'clips'));
});
afterAll(async () => {
  if ((await readFilm())?.status === 'working') await stop();
  await remove();
});

const footage = () => Promise.all(['bir.mp4', 'iki.mp4'].map(async (name) => {
  const { size, mtimeMs } = await stat(path.join(clips, name));
  return { size, mtimeMs };
}));
/** The questions so far, by the names of their folders. */
const asked = async () => (await readdir(path.join(data, 'chat'))).filter((name) => /^\d+$/.test(name)).toSorted();

it('makes a film, goes on after the end of its process, and changes the film', { timeout: 4 * MINUTE }, async () => {
  const before = await footage();
  expect(await start(clips)).toContain('The app has taken over 4 files.');
  // Which way is up is asked for all of them together.
  expect(await film(['next'])).toMatch(/^Question 1: Which way is up\?, 2 pictures\n/);
  expect(await failed(['answer', '1'], '{"recordings":[{"name":"V1"}]}')).toMatch(/^The answer was not taken:\n- recordings\[0\]\.shown_by: /);
  expect(await failed(['answer', '7'], '{}')).toBe('There is no question 7.\n');

  const { questions: [opening], pid } = await untilDirecting();
  const text = await film(['next']);
  expect(text).toMatch(new RegExp(`^Question ${opening!.number}: Direct the film`));
  expect(text).toContain('<request>\nKısa ve sakin bir film olsun.\n</request>');
  await direct(TWO_SHOTS);
  const { questions: [built] } = await untilDirecting();

  // The machine is switched off. The answer comes before it works again.
  process.kill(pid!, 'SIGKILL');
  await answer(built!, [FINISH]);
  const done = await untilDirecting();
  expect(done).toMatchObject({ status: 'done', starts: 2, film: { title: 'Çubuklar', seconds: 2, width: 1920, height: 1080 } });
  const report = await film(['next']);
  expect(report).toContain(`The film is finished: ${done.film!.file}\nÇubuklar, 0:02 min, 1920×1080`);
  expect(report).toContain('Çubuklar dans eder.\n- Kısa tuttum, çünkü çekim az.');
  expect(report).toContain('- “boş.mp4” boş, kullanılmadı.\n- “bir kopya.mp4” zaten var (“bir.mp4”), ikinci kez eklenmedi.');
  const frames = await readFrames(done.film!.file);
  expect([frames.length, frames[0], frames[30]]).toEqual([60, '1:0', '2:30']);

  // Nobody had to answer anything twice, and the footage is as it was.
  const numbers = await asked();
  const requests = await Promise.all(numbers.map((name) => readFile(path.join(data, 'chat', name, 'request.md'), 'utf8')));
  expect(new Set(requests).size).toBe(numbers.length);
  expect(await footage()).toEqual(before);

  await film(['change', '--wish', 'İkinci çekimi çıkar.']);
  const { questions: [wish] } = await untilDirecting();
  expect(wish!.number).toBe(numbers.length + 1);
  expect(await film(['next'])).toContain('The person has watched it and now wants a change.');
  expect(await failed(['answer', String(built!.number)], '{}')).toBe(`Question ${built!.number} belongs to an earlier film.\n`);
  await answer(wish!, [change({ action: 'remove', ids: ['s2'] }), FINISH]);
  const changed = await untilDirecting();
  expect(changed).toMatchObject({ status: 'done', film: { seconds: 1 } });
  // Both films stay.
  expect((await readdir(path.join(data, 'films'))).toSorted()).toEqual(['Çubuklar 2.mp4', 'Çubuklar.mp4']);
  expect(path.basename(changed.film!.file)).toBe('Çubuklar 2.mp4');
});
