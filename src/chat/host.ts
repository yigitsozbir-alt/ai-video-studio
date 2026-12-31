import { copyFile, link, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { EditJob } from '../core/edit.ts';
import { createId } from '../core/ids.ts';
import { UNNAMED } from '../core/project.ts';
import { listStoredAssets, updateAsset } from '../server/asset-store.ts';
import { addAsset, retryAsset } from '../server/assets.ts';
import { claimDataFolder } from '../server/claim.ts';
import { createEdit, deleteEdit, getEdit, listEdits, restoreTimeline, retryEdit } from '../server/edits.ts';
import { HttpError } from '../server/errors.ts';
import { finishedExport } from '../server/exports.ts';
import { copyInPlace, listDirectory } from '../server/files.ts';
import { paths } from '../server/paths.ts';
import { createProject, getProject } from '../server/projects.ts';
import { openBridge } from './bridge.ts';
import { installedHeadlessShell } from './browser.ts';
import { readFilm, writeFilm, type ChatFilm, type FinishedFilm } from './film.ts';
import { isSameFile } from './same.ts';

/** Makes the film of a chat from the first file to the MP4. Started by film.ts, and works on alone. */

/** Questions that are open side by side. Enough for all videos of most films, so helpers can divide them. */
const SIDE_BY_SIDE = 40;
/** Milliseconds between two looks at how far the app is. */
const LOOK = 500;

class FilmRecord {
  #film: ChatFilm;
  #writing: Promise<void> = Promise.resolve();

  constructor(film: ChatFilm) {
    this.#film = film;
  }

  get film(): ChatFilm {
    return this.#film;
  }

  /** Resolves once it is written down. */
  change(change: Partial<ChatFilm>): Promise<void> {
    const next = { ...this.#film, ...change };
    if (JSON.stringify(next) !== JSON.stringify(this.#film)) {
      this.#film = next;
      this.#writing = this.#writing.then(() => writeFilm(next));
    }
    return this.#writing;
  }
}

const film = await readFilm();
if (!film) throw new Error('There is no film to make');
const record = new FilmRecord(film);
// Gives the data folder back.
process.once('SIGTERM', () => process.exit(143));
try {
  await work(record);
} catch (error) {
  console.error('The film could not be made:', error);
  const detail = error instanceof HttpError && typeof error.details.detail === 'string' ? error.details.detail : null;
  await record.change({ status: 'failed', questions: [], error: { message: (error as Error).message, detail } });
}
process.exit(0);

async function work(record: FilmRecord): Promise<void> {
  if (!(await claimDataFolder())) throw new HttpError(409, 'data_in_use', 'Veri klasörünü başka bir sunucu kullanıyor.');
  const bridge = await openBridge({
    ...{ directory: paths.chat(), film: record.film.id },
    onChange: (questions) => void record.change({ questions }),
  });
  // The processes that do the work get these settings from here.
  Object.assign(process.env, bridge.env, { AI_CONCURRENCY: String(SIDE_BY_SIDE), AI_TIMEOUT: String(7 * 24 * 60 * 60) });
  process.env.RENDER_BROWSER_EXECUTABLE ||= installedHeadlessShell() ?? '';
  await record.change({ pid: process.pid, address: bridge.address });

  const projectId = record.film.projectId ?? (await createProject(UNNAMED)).id;
  await record.change({ projectId });
  // What failed for a passing reason gets another chance.
  if (record.film.isRetry || record.film.order.isChange) {
    for (const { id, status, made } of await listStoredAssets(projectId)) {
      if (made) continue;
      if (status === 'failed') await retryAsset(projectId, id);
      else if (status === 'processing') await updateAsset(projectId, id, { attempts: 0 });
    }
  }
  await addFiles(projectId, record);

  // This also goes on with an edit that was interrupted.
  const { edits } = await listEdits(projectId);
  const isOpen = ({ status }: EditJob) => status === 'queued' || status === 'working';
  const { order } = record.film;
  const isOurs = ({ brief, isChange }: EditJob) => isChange === order.isChange && JSON.stringify(brief) === JSON.stringify(order.brief);
  // Somebody gave it up and wants something else now.
  for (const given of edits) {
    if (!isOpen(given) || isOurs(given)) continue;
    await deleteEdit(projectId, given.id);
    // It may be on the timeline already, and the next change starts from there.
    const last = edits.find(({ status }) => status === 'done');
    if (last && (await getProject(projectId)).editId === given.id) await restoreTimeline(projectId, { edit: last.id });
  }
  let edit = edits.find(({ id }) => id === record.film.editId) ?? edits.find((one) => isOpen(one) && isOurs(one));
  if (!edit) edit = await createEdit(projectId, record.film.order);
  else if (edit.status === 'failed' && record.film.isRetry) edit = await retryEdit(projectId, edit.id);
  await record.change({ editId: edit.id, isRetry: false });

  for (;;) {
    const { status, moment, error, warnings, result, video } = await getEdit(projectId, edit.id);
    if (status === 'failed') return record.change({ status: 'failed', moment, questions: [], error });
    if (status === 'done') {
      const { title, summary, decisions, missing } = result!;
      const { width, height, duration: seconds } = video!;
      const file = await handOver(projectId, video!.id);
      const done: FinishedFilm = { ...{ file, title, summary, decisions, missing, seconds, width, height }, bytes: (await stat(file)).size };
      return record.change({ status: 'done', moment: null, questions: [], film: done, notes: [...record.film.notes, ...warnings] });
    }
    await record.change({ moment });
    await sleep(LOOK);
  }
}

interface Added {
  file: string;
  name: string;
  size: number;
}

/** Gives the files of the order to the app and strikes them off, so after an interruption only the others are added. */
async function addFiles(projectId: string, record: FilmRecord): Promise<void> {
  const known = (await listStoredAssets(projectId)).filter(({ made }) => !made);
  const there = known.map(({ id, name, size }): Added => ({ file: path.join(paths.asset(projectId, id), 'original'), name, size }));
  const { order } = record.film;
  const now = Date.now();
  for (const [index, file] of order.files.entries()) {
    const name = path.basename(file).normalize('NFC');
    const { size } = await stat(file);
    const same = await sameIn(there, file, size);
    const problem = size === 0 ? `“${name}” boş, kullanılmadı.` : same && `“${name}” zaten var (“${same.name}”), ikinci kez eklenmedi.`;
    if (!problem) {
      // The app gets a second name for the file, or a copy where that is not possible. It never writes into it.
      const handed = path.join(paths.chat(), `${createId()}.tmp`);
      await link(file, handed).catch(() => copyFile(file, handed));
      // They keep the order in which they were named.
      const { id } = await addAsset(projectId, { file: handed, name, size, time: now + index });
      there.push({ file: path.join(paths.asset(projectId, id), 'original'), name, size });
    }
    const notes = problem ? [...record.film.notes, problem] : record.film.notes;
    await record.change({ notes, order: { ...order, files: order.files.slice(index + 1) } });
  }
}

/** People often send a file twice. */
async function sameIn(there: readonly Added[], file: string, size: number): Promise<Added | null> {
  for (const other of there) if (other.size === size && (await isSameFile(file, other.file))) return other;
  return null;
}

/** Puts the video where people find it, under its title. An earlier film with the same title stays. */
async function handOver(projectId: string, exportId: string): Promise<string> {
  const { file, downloadName } = await finishedExport(projectId, exportId);
  await mkdir(paths.films(), { recursive: true });
  const taken = new Set(await listDirectory(paths.films()));
  const title = path.basename(downloadName, '.mp4');
  let name = downloadName;
  for (let number = 2; taken.has(name); number += 1) name = `${title} ${number}.mp4`;
  const target = path.join(paths.films(), name);
  await copyInPlace(file, target);
  return target;
}
