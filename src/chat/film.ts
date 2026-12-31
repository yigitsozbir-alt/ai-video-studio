import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Brief, EditError, EditMoment } from '../core/edit.ts';
import { hasErrorCode } from '../server/errors.ts';
import { readJson, remove, writeJson } from '../server/files.ts';
import { paths } from '../server/paths.ts';
import { answerTo, type Question } from './questions.ts';

/**
 * The film that is being made in a chat. A process of its own does the work and
 * writes down how far it is. The commands only look at that, so they end
 * quickly and any of them may be the last one for hours.
 */

export interface Order {
  brief: Brief;
  /** Footage that is added, as full paths. */
  files: string[];
  /** Changes the last film instead of making a new one. */
  isChange: boolean;
}

export interface FinishedFilm {
  file: string;
  bytes: number;
  title: string;
  summary: string;
  decisions: string[];
  /** What of the wish could not be done. */
  missing: string | null;
  seconds: number;
  width: number;
  height: number;
}

export interface ChatFilm {
  id: string;
  order: Order;
  projectId: string | null;
  /** Project of the last film that was finished, which is the one that people mean when they want a change. */
  finished: string | null;
  editId: string | null;
  status: 'working' | 'done' | 'failed';
  moment: EditMoment | null;
  questions: Question[];
  /** What was left out, in sentences. */
  notes: string[];
  error: EditError | null;
  film: FinishedFilm | null;
  /** The process that does the work, where it can be reached, and how often it was started. */
  pid: number | null;
  address: string | null;
  starts: number;
  /** It failed before, and somebody wants it to be tried once more. */
  isRetry: boolean;
}

/** Something that whoever runs a command has to know. */
export class Problem extends Error {}

export const ROOT = path.resolve(import.meta.dirname, '../..');
/** Starts after which something must be wrong with the film itself. */
const MOST_STARTS = 4;
/** Milliseconds until the process has to be there. */
const PATIENCE = 60_000;

const filmFile = () => path.join(paths.chat(), 'film.json');
export const logFile = () => path.join(paths.chat(), 'log.txt');

export const readFilm = (): Promise<ChatFilm | null> => readJson<ChatFilm>(filmFile());
export const writeFilm = (film: ChatFilm): Promise<void> => writeJson(filmFile(), film);

async function requireFilm(): Promise<ChatFilm> {
  const film = await readFilm();
  if (!film) throw new Problem('No film was started yet.');
  return film;
}

/** Hands the order over to a process that goes on by itself. */
export async function begin(order: Order): Promise<ChatFilm> {
  return alone(async () => {
    const last = await readFilm();
    if (last?.status === 'working') throw new Problem('A film is still being made. Finish it first, or give it up with stop.');
    const finished = last?.status === 'done' ? last.projectId : (last?.finished ?? null);
    if (order.isChange && !finished) throw new Problem('No film was finished yet, so none can be changed. Use start with the whole wish.');
    return launch({
      ...{ id: randomUUID(), order, projectId: order.isChange ? finished : null, finished, editId: null },
      ...{ status: 'working', moment: null, questions: [], notes: [], error: null, film: null },
      ...{ pid: null, address: null, starts: 0, isRetry: false },
    });
  });
}

/** Tries a film again that failed. What was finished before is not done twice. */
export async function retry(): Promise<ChatFilm> {
  return alone(async () => {
    const film = await requireFilm();
    if (film.status !== 'failed') throw new Problem('The last film did not fail.');
    return launch({ ...film, status: 'working', error: null, starts: 0, isRetry: true });
  });
}

export async function stop(): Promise<void> {
  // While somebody starts the process, nobody knows it yet.
  return alone(async () => {
    const film = await requireFilm();
    if (film.status !== 'working') throw new Problem('No film is being made.');
    if (film.pid !== null && (await isAlive(film))) {
      process.kill(film.pid);
      while (await isAlive(film)) await sleep(100);
    }
    await writeFilm({ ...film, status: 'failed', questions: [], error: { message: 'Durduruldu.', detail: null } });
  });
}

/** Milliseconds between two looks, and between two checks of the process. */
const LOOK = 250;
const CHECK = 3000;
/** Milliseconds after which no more questions are expected. The pictures of footage take a while to prepare. */
const patienceIn = ({ moment }: ChatFilm): number => (moment?.stage === 'watching' ? 6000 : 1000);

/** Waits until somebody has to answer something or the film is over, or until the time is up. */
export async function follow(milliseconds: number, patience = patienceIn): Promise<ChatFilm> {
  const end = Date.now() + milliseconds;
  let [count, since, checked] = [0, Date.now(), 0];
  for (;;) {
    const film = await requireFilm();
    if (film.status !== 'working') return film;
    const questions = await openOf(film);
    if (questions.length !== count) [count, since] = [questions.length, Date.now()];
    // Questions about footage come in groups. Whoever sees all of them can divide them.
    const isComplete = questions.some(({ wants }) => wants === 'calls') || Date.now() - since >= patience(film);
    if (Date.now() >= end || (count > 0 && isComplete)) return { ...film, questions };
    if (Date.now() - checked >= CHECK) {
      if (!(await isAlive(film))) await alone(() => revive(film)).catch(onlyIfBusy);
      checked = Date.now();
    }
    await sleep(LOOK);
  }
}

/** The questions that nobody has answered yet. */
export async function openOf({ questions }: Pick<ChatFilm, 'questions'>): Promise<Question[]> {
  const answers = await Promise.all(questions.map(answerTo));
  return questions.filter((_, index) => answers[index] === null);
}

class Busy extends Problem {}

const onlyIfBusy = (error: unknown): void => {
  if (!(error instanceof Busy)) throw error;
};

/** Commands may run side by side, but only one of them can start the process. */
async function alone<T>(task: () => Promise<T>): Promise<T> {
  const note = path.join(paths.chat(), 'starting');
  await mkdir(paths.chat(), { recursive: true });
  try {
    await writeFile(note, '', { flag: 'wx' });
  } catch (error) {
    if (!hasErrorCode(error, 'EEXIST')) throw error;
    const age = Date.now() - (await stat(note).then(({ mtimeMs }) => mtimeMs, () => Date.now()));
    // Whoever left it was killed.
    if (age > 2 * PATIENCE) await remove(note);
    throw new Busy('Another command is starting the work at this moment. Look at it with next.');
  }
  try {
    return await task();
  } finally {
    await remove(note);
  }
}

/** Goes on after the computer was restarted or the process was killed. */
async function revive(seen: ChatFilm): Promise<void> {
  const film = await requireFilm();
  // It may have come to its end between two looks.
  if (film.status !== 'working' || film.pid !== seen.pid) return;
  if (film.starts >= MOST_STARTS) {
    const error = { message: `The work ended ${film.starts} times before it was done.`, detail: await lastLines() };
    return writeFilm({ ...film, status: 'failed', questions: [], error });
  }
  await launch(film);
}

export async function lastLines(count = 15): Promise<string> {
  const log = await readFile(logFile(), 'utf8').catch(() => '');
  return log.trimEnd().split('\n').slice(-count).join('\n');
}

/** Whether the process still does the work. Its number alone says little, because numbers are used again. */
async function isAlive({ address, pid }: Pick<ChatFilm, 'address' | 'pid'>): Promise<boolean> {
  if (!address) return false;
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(10_000) });
    return ((await response.json()) as { pid?: number }).pid === pid;
  } catch {
    return false;
  }
}

async function launch(film: ChatFilm): Promise<ChatFilm> {
  await writeFilm({ ...film, pid: null, address: null, questions: [], starts: film.starts + 1 });
  const log = openSync(logFile(), 'a');
  // Its folder has to be the one of the app, which looks for its programs there.
  const child = spawn(process.execPath, [path.join(ROOT, 'src/chat/host.ts')], {
    ...{ cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', log, log] },
  });
  closeSync(log);
  let isOver = false;
  child.once('error', () => (isOver = true)).once('exit', () => (isOver = true));
  const end = Date.now() + PATIENCE;
  for (;;) {
    const now = await requireFilm();
    if (now.address || now.status !== 'working') {
      child.unref();
      // It was only slow to answer, and still holds the folder.
      if (now.status === 'failed' && (await isAlive(film))) {
        await writeFilm(film);
        return film;
      }
      return now;
    }
    if (isOver || Date.now() > end) {
      const failed: ChatFilm = { ...now, status: 'failed', error: { message: 'The work could not be started.', detail: await lastLines() } };
      await writeFilm(failed);
      return failed;
    }
    await sleep(100);
  }
}
