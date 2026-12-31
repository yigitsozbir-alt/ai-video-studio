import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import { change, compose, FINISH, submit } from '../support/film.ts';
import { readFrames, readSound, tone, toneLevel } from '../support/media.ts';
import { range } from '../support/page.ts';
import { makeFilmByItself, tellProblems } from './by-itself.ts';
import { Phone } from './phone.ts';

/**
 * Makes a film in Safari on a simulated iPhone: `npm run build:web && npm run
 * test:iphone`. Needs a Mac with Xcode. In the middle of the second film
 * somebody looks at another app for a while. In the end the page is opened once
 * more, and the film has to be the same.
 */

const OUT = 'test-results/iphone';
const began = Date.now();
const say = (text: string) => console.info(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s  ${text}`);

const run = promisify(execFile);
const simctl = async (...args: string[]) => (await run('xcrun', ['simctl', ...args], { maxBuffer: 2 ** 26 })).stdout;

/** The first iPhone of the newest system, or the one that is asked for. */
async function findPhone(name = 'iPhone'): Promise<{ udid: string; label: string }> {
  const { devices } = JSON.parse(await simctl('list', 'devices', 'available', '--json')) as { devices: Record<string, Array<{ udid: string; name: string }>> };
  const systems = Object.keys(devices).filter((system) => system.includes('.iOS-') && devices[system]!.some((device) => device.name.startsWith(name)));
  const newest = systems.toSorted((one, other) => one.localeCompare(other, 'en', { numeric: true })).at(-1);
  if (!newest) throw new Error(`There is no simulated ${name} here.`);
  const device = devices[newest]!.find((one) => one.name.startsWith(name))!;
  return { udid: device.udid, label: `${device.name}, ${newest.split('.').at(-1)}` };
}

/** A phone that has just started sometimes needs a while before it can open something. */
async function open(udid: string, url: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await simctl('openurl', udid, url);
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      say(`Could not open the page yet: ${String(error)}`);
      await sleep(5000);
    }
  }
}

const same = (name: string, found: unknown, wanted: unknown) => {
  if (!isDeepStrictEqual(found, wanted)) throw new Error(`${name}: ${JSON.stringify(found)} instead of ${JSON.stringify(wanted)}`);
  say(`${name} is right.`);
};

const { udid, label } = await findPhone(process.argv[2]);
say(`Starting ${label}`);
await mkdir(OUT, { recursive: true });
await simctl('bootstatus', udid, '-b');
say('It has started.');

let films = 0;
const phone = await Phone.start({
  turn: ({ number }) => {
    if (number === 1) films += 1;
    if (films === 1) return number === 1 ? [compose, submit()] : [FINISH];
    return number === 1 ? [change({ action: 'set', id: 's1', fields: { out: 1.2 } })] : [FINISH];
  },
});
const footage = await Promise.all([
  phone.video('bir.mp4', { id: 1, frames: 90, sound: tone(300, 0.3) }),
  phone.video('iki.mp4', { id: 2, frames: 90, sound: tone(700, 0.3) }),
]);
phone.inject(tellProblems, '/test/said');
phone.inject(makeFilmByItself, { files: footage.map((file) => path.basename(file)), wish: 'Kısa ve sakin bir film olsun.', change: 'Başı daha kısa olsun.' });

let pictures = 0;
let isLooking = false;
/** Keeps a picture of the screen. The first ones take up to half a minute, so whoever cannot wait gets none. */
async function look(): Promise<void> {
  if (isLooking) return;
  isLooking = true;
  try {
    await simctl('io', udid, 'screenshot', path.join(OUT, `${String((pictures += 1)).padStart(2, '0')}.png`));
  } catch (error) {
    say(`There is no picture: ${String(error)}`);
  } finally {
    isLooking = false;
  }
}

/** The name and size of everything in an MP4, for whoever only has the log. */
async function describe(file: string): Promise<string> {
  const bytes = await readFile(file);
  const boxes: string[] = [];
  for (let at = 0; at + 16 <= bytes.length; ) {
    const short = bytes.readUInt32BE(at);
    const size = short === 1 ? Number(bytes.readBigUInt64BE(at + 8)) : short;
    boxes.push(`${bytes.toString('latin1', at + 4, at + 8)} ${size}`);
    if (size < 8) break;
    at += size;
  }
  return `${path.basename(file)}, ${bytes.length} bytes: ${boxes.join(', ')}`;
}
try {
  await open(udid, phone.url);
  let heard = 0;
  let isAway = false;
  for (let last = ''; last !== 'Done.'; ) {
    if (heard === phone.said.length) {
      if (Date.now() - began > 20 * 60_000) throw new Error('It takes too long.');
      await sleep(100);
      continue;
    }
    last = phone.said[heard]!;
    heard += 1;
    say(last);
    if (last.startsWith('Failed:')) throw new Error(last);
    void look();
    if (films === 2 && last === 'Video oluşturuluyor' && !isAway) {
      isAway = true;
      await simctl('launch', udid, 'com.apple.Preferences');
      say('Somebody looks at the settings of the phone.');
      await sleep(15_000);
      await simctl('launch', udid, 'com.apple.mobilesafari');
      say('Somebody is back.');
    }
  }
  await look();

  const [first, second, kept] = phone.saved;
  same('The first film', await readFrames(first!), [...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30)]);
  same('The second film', await readFrames(second!), [...range(1, 15, 21), ...range(2, 30, 24), ...range(1, 60, 30)]);
  const sound = await readSound(first!);
  const levels = [toneLevel(sound, 440, 1.2, 1.8), toneLevel(sound, 300, 0.2, 0.8), toneLevel(sound, 700, 1.2, 1.8)];
  say(`Music ${levels[0]}, voice ${levels[1]}, what should not be heard ${levels[2]}`);
  same('Its sound', [levels[0]! > 0.02, levels[1]! > 0.02, levels[2]! < 0.003], [true, true, true]);
  same('What was kept', (await readFile(second!)).equals(await readFile(kept!)), true);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  for (const file of phone.saved) say(await describe(file));
  await look();
} finally {
  await phone.stop();
}
