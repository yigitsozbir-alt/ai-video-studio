import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from './config.ts';
import { hasErrorCode } from './errors.ts';
import { writeJson } from './files.ts';
import { paths } from './paths.ts';
import { singleton } from './singleton.ts';

/**
 * A data folder belongs to one server at a time, because queues and locks live
 * in memory. Two servers would do the same work twice and write over each
 * other's files. So a running server keeps a note in the folder and touches it
 * every few seconds. One that finds such a note first looks whether it is still
 * being touched.
 */

interface Claim {
  id: string;
  pid: number;
  host: string;
}

/** Milliseconds between two touches. */
const BEAT = 5000;
/** Milliseconds after which a server that does not touch its note counts as gone. */
const SILENCE = 15_000;

const own = singleton<Claim>('data-claim', () => ({ id: randomUUID(), pid: process.pid, host: os.hostname() }));

const takenText = () =>
  `Bu veri klasörünü başka bir sunucu kullanıyor: ${config.dataDir}\nÖnce onu kapatın ya da DATA_DIR ayarıyla bu sunucuya başka bir klasör verin.`;

/** False when another server uses the folder. Then this one must not go on. */
export async function claimDataFolder({ beat = BEAT, silence = SILENCE } = {}): Promise<boolean> {
  try {
    await mkdir(config.dataDir, { recursive: true });
    if (!(await take(silence))) {
      console.error(takenText());
      return false;
    }
  } catch (error) {
    // Somebody whose disk is full still has to be able to delete something.
    console.error(`Veri klasörüne yazılamıyor: ${config.dataDir}`, error);
  }
  setInterval(() => void touch(), beat).unref();
  process.on('exit', release);
  return true;
}

async function take(silence: number): Promise<boolean> {
  try {
    await writeFile(paths.claim(), JSON.stringify(own), { flag: 'wx' });
    return true;
  } catch (error) {
    if (!hasErrorCode(error, 'EEXIST')) throw error;
  }
  if (await isAlive(silence)) return false;
  await writeJson(paths.claim(), own);
  return true;
}

/** Whether the server that left the note is still running. */
async function isAlive(silence: number): Promise<boolean> {
  const other = parse(await readFile(paths.claim(), 'utf8').catch(() => ''));
  if (other?.id === own.id || (other?.host === own.host && !isRunning(other.pid))) return false;
  console.info(`Checking whether another server uses ${config.dataDir}`);
  const before = await lastTouch();
  for (let waited = 0; waited < silence; waited += 100) {
    await sleep(100);
    const last = await lastTouch();
    if (last !== before) return last !== null;
  }
  return false;
}

function parse(text: string): Claim | null {
  try {
    return JSON.parse(text) as Claim;
  } catch {
    // The power may have gone while it was written.
    return null;
  }
}

function isRunning(pid: number): boolean {
  // Numbers are used again, in a container even at every start.
  if (pid === process.pid || isDefunct(pid)) return false;
  try {
    return process.kill(pid, 0);
  } catch (error) {
    // It exists, but belongs to somebody else.
    return hasErrorCode(error, 'EPERM');
  }
}

/** Whether it has ended, and only its number is still taken. In containers often nothing cleans that up. Linux tells. */
function isDefunct(pid: number): boolean {
  try {
    return /\) Z [^)]*$/.test(readFileSync(`/proc/${pid}/stat`, 'latin1'));
  } catch {
    return false;
  }
}

/** Null when the note is gone. */
const lastTouch = (): Promise<number | null> =>
  stat(paths.claim()).then(
    ({ mtimeMs }) => mtimeMs,
    () => null,
  );

/** Ends this server when another one took over, for example while the computer was asleep. */
async function touch(): Promise<void> {
  const current = parse(await readFile(paths.claim(), 'utf8').catch(() => ''));
  if (current && current.id !== own.id) {
    console.error(takenText());
    process.exit(1);
  }
  // A network drive may be away for a moment.
  await utimes(paths.claim(), new Date(), new Date()).catch(() => {});
}

function release(): void {
  try {
    if (parse(readFileSync(paths.claim(), 'utf8'))?.id === own.id) rmSync(paths.claim());
  } catch {
    // It is gone already.
  }
}
