import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isPending, type AssetKind, type QuarterTurns } from '../core/asset.ts';
import { assetOf, documentDuration, documentSchema, type ProjectDocument } from '../core/document.ts';
import {
  shotsOf,
  stampOf,
  type AssetUses,
  type Brief,
  type Cost,
  type EditError,
  type EditJob,
  type EditList,
  type EditMoment,
  type EditNews,
  type EditStage,
  type EditStatus,
  type EditUpdate,
  type KeptTimeline,
} from '../core/edit.ts';
import type { ExportJob } from '../core/export.ts';
import { HOST } from '../core/host.ts';
import { createId } from '../core/ids.ts';
import { UNNAMED, type ProjectSummary, type StoredProject } from '../core/project.ts';
import { removeAssetClips, usesAsset } from '../core/timeline.ts';
import { Claude, ClaudeError } from '../director/claude.ts';
import { fileOf, labelAll, toRecord } from '../director/footage.ts';
import { findTurns } from '../director/orient.ts';
import { FILM_FILE, type DirectJob, type DirectReport, type Film } from '../worker/messages.ts';
import { analysisFinished, retryAnalysis } from './analysis.ts';
import { listStoredAssets, readAsset, updateAsset, type StoredAsset } from './asset-store.ts';
import { addSounds, coverOf, listAssets, turnAsset } from './assets.ts';
import { requireClaude, requireRoom } from './claude.ts';
import { config } from './config.ts';
import { HttpError } from './errors.ts';
import { createExport, deleteExport, exportOf, getExport, knownCause, listExports } from './exports.ts';
import { toolchains } from './ffmpeg.ts';
import { listDirectory, readJson, remove, writeJson } from './files.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';
import { fingerprintOf, getProject, listProjects, replaceDocument } from './projects.ts';
import { JobQueue } from './queue.ts';
import { singleton } from './singleton.ts';
import { removeFolder } from './trash.ts';
import { runInProcess } from './worker-process.ts';

/**
 * From a wish to a finished video without anybody's help: waits for the
 * footage, has it analysed, lets the director make the film, puts it on the
 * timeline and renders it. Every step is written down, so the work goes on after
 * a restart. A timeline that somebody changed by hand is never lost: it is kept
 * when another one takes its place.
 */

type StoredEdit = Omit<EditJob, 'moment' | 'video'> & {
  /** Where the work stopped when it failed. */
  stage: EditStage | null;
  /** Times the work was started. */
  attempts: number;
  /** What was asked for before, when it changes a film. The oldest first. */
  requests: string[];
  /** Names of the sources in the plan, by asset. */
  labels: Record<string, string>;
  exportId: string | null;
};

interface StoredTimeline extends Omit<KeptTimeline, 'seconds'> {
  document: ProjectDocument;
}

/** The app speaks Turkish. */
const LANGUAGE = 'Turkish';
const MOST_EVENTS = 300;
const POLL = 400;
/** Size and quality of the video that is rendered without being asked for. */
const VIDEO = { resolution: 1080, quality: 'standard' } as const;

const queue = singleton('edit-queue', () => new JobQueue(() => config.editConcurrency));
const active = singleton('edits-active', () => new Map<string, Running>());

const editKey = (projectId: string, editId: string) => `${projectId}/${editId}`;
const editFile = (projectId: string, editId: string) => path.join(paths.edit(projectId, editId), 'edit.json');
const filmFile = (projectId: string, editId: string) => path.join(paths.edit(projectId, editId), FILM_FILE);
const now = () => new Date().toISOString();

const isOpen = ({ status }: { status: EditStatus }) => status === 'queued' || status === 'working';

/** Whether the AI is working on a project right now. */
export const isEditing = (projectId: string): boolean => queue.keys.some((key) => key.startsWith(`${projectId}/`));

/** For work that would take something away from under the AI. */
export function refuseWhileEditing(projectId: string): void {
  if (isEditing(projectId)) throw new HttpError(409, 'edit_running', 'Kurgu hazırlanırken bu yapılamaz. Bitmesini bekleyin ya da kurguyu durdurun.');
}

export async function projectSummaries(): Promise<ProjectSummary[]> {
  return Promise.all(
    (await listProjects()).map(async ({ picture, ...project }) => {
      const cover = picture ?? (await firstFootage(project.id));
      return { ...project, coverUrl: cover && (await coverOf(project.id, cover)), isEditing: isEditing(project.id) };
    }),
  );
}

async function firstFootage(projectId: string): Promise<string | null> {
  const footage = (await listStoredAssets(projectId)).filter(({ kind, status }) => kind !== 'audio' && status === 'ready');
  return footage[0]?.id ?? null;
}

/** An edit that is being worked on. Its changes are written down one after the other. */
class Running {
  edit: StoredEdit;
  moment: EditMoment | null = null;
  readonly #file: string;
  #writing: Promise<void> = Promise.resolve();

  constructor(file: string, edit: StoredEdit) {
    this.#file = file;
    this.edit = edit;
  }

  change(change: Partial<StoredEdit>): Promise<void> {
    this.edit = { ...this.edit, ...change };
    return this.#write(this.edit);
  }

  /** How it ended. This shows only once it has left the queue, because before that it cannot be started again. */
  end(change: Partial<StoredEdit>): Promise<void> {
    return this.#write({ ...this.edit, ...change, finishedAt: now() });
  }

  /** For changes that nobody waits for. */
  note(change: Partial<StoredEdit>): void {
    this.change(change).catch((error: unknown) => console.error(`Could not write ${this.#file}`, error));
  }

  warn(text: string): void {
    if (!this.edit.warnings.includes(text)) this.note({ warnings: [...this.edit.warnings, text] });
  }

  tell(news: EditNews): void {
    this.note({ events: [...this.edit.events, { at: now(), ...news }].slice(-MOST_EVENTS) });
  }

  at(stage: EditStage, change: Partial<EditMoment> = {}): void {
    this.moment = { stage, step: null, fraction: null, shots: null, ...change };
  }

  written(): Promise<void> {
    return this.#writing.catch(() => {});
  }

  #write(edit: StoredEdit): Promise<void> {
    // A problem with one change was told to whoever waited for it.
    this.#writing = this.#writing.catch(() => {}).then(() => writeJson(this.#file, edit));
    return this.#writing;
  }
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

function toEdit(projectId: string, stored: StoredEdit, exports: readonly ExportJob[]): EditJob {
  const running = active.get(editKey(projectId, stored.id));
  const { stage, attempts: _attempts, requests: _requests, labels: _labels, exportId, ...edit } = running?.edit ?? stored;
  const stopped = stage && !isOpen(edit) ? { stage, step: null, fraction: null, shots: null } : null;
  return {
    ...edit,
    moment: running?.moment ?? stopped,
    // While it is being rendered, that is a stage of the edit.
    video: exports.find(({ id, status }) => id === exportId && status === 'done') ?? null,
  };
}

/** The newest first. Work that a restart interrupted goes on. */
async function storedEdits(projectId: string): Promise<StoredEdit[]> {
  const ids = await listDirectory(paths.edits(projectId));
  const edits = await Promise.all(
    ids.map(async (id) => {
      // Asked first, because an edit is in the queue from before its record exists until after its result is written.
      const isQueued = queue.has(editKey(projectId, id));
      const edit = await readJson<StoredEdit>(editFile(projectId, id));
      if (!edit || isQueued || !isOpen(edit)) return edit;
      if (edit.attempts < HOST.attempts) {
        await enqueue(projectId, edit);
        return edit;
      }
      const error = { message: HOST.words.editInterrupted, detail: null };
      const failed: StoredEdit = { ...edit, status: 'failed', error, finishedAt: now() };
      await writeJson(editFile(projectId, id), failed);
      return failed;
    }),
  );
  return edits.filter((edit) => edit !== null).toSorted((a, b) => b.number - a.number);
}

async function requireEdit(projectId: string, editId: string): Promise<StoredEdit> {
  const edit = await readJson<StoredEdit>(editFile(projectId, editId));
  if (!edit) throw new HttpError(404, 'edit_not_found', 'Bu kurgu bulunamadı. Silinmiş olabilir.');
  return edit;
}

export async function listEdits(projectId: string): Promise<EditList> {
  const project = await getProject(projectId);
  const { document, editId = null } = project;
  const [edits, kept, exports, video] = await Promise.all([
    storedEdits(projectId),
    keptTimelines(projectId),
    listExports(projectId),
    exportOf(projectId, document),
  ]);
  const seconds = secondsOf(document);
  const isEmpty = seconds === 0;
  return {
    name: document.name,
    edits: edits.map((edit) => toEdit(projectId, edit, exports)),
    kept: kept.map(({ document: timeline, ...record }) => ({ ...record, seconds: secondsOf(timeline) })),
    current: {
      ...{ editId, isEmpty, seconds, video, shots: shotsOf(document) },
      isByHand: !isEmpty && !(await isFilmOf(projectId, editId, document)),
    },
  };
}

const secondsOf = (document: ProjectDocument): number => documentDuration(document) / document.settings.fps;

/** For somebody who follows it. `known` is the stamp of the events that they have. */
export async function getEdit(projectId: string, editId: string, known?: string): Promise<EditUpdate> {
  const edit = toEdit(projectId, await requireEdit(projectId, editId), await listExports(projectId));
  return { ...edit, events: stampOf(edit.events) === known ? null : edit.events };
}

/* ------------------------------------------------------------------ */
/* Starting and stopping                                               */
/* ------------------------------------------------------------------ */

const editsLock = (projectId: string) => `edits:${projectId}`;

/** Kinds of the files that Claude has not watched yet. */
async function unseenOf(projectId: string, footage: readonly StoredAsset[]): Promise<AssetKind[]> {
  const files = footage.filter(({ kind, status }) => kind !== 'audio' && status !== 'failed');
  const notes = await Promise.all(files.map(({ id }) => readJson(path.join(paths.asset(projectId, id), 'observation.json'))));
  return files.filter((_, index) => notes[index] === null).map(({ kind }) => kind);
}

/** With `isChange` the film on the timeline is changed. Otherwise a new one is made. */
export async function createEdit(projectId: string, { brief, isChange }: { brief: Brief; isChange: boolean }): Promise<EditJob> {
  return withLock(editsLock(projectId), async () => {
    await getProject(projectId);
    const footage = (await listStoredAssets(projectId)).filter(({ made }) => !made);
    if (!footage.some(({ kind, status }) => kind !== 'audio' && status !== 'failed')) {
      throw new HttpError(400, 'no_footage', 'Önce en az bir video ya da fotoğraf ekleyin.');
    }
    const edits = await storedEdits(projectId);
    if (edits.some(isOpen)) throw new HttpError(409, 'edit_running', 'Bu proje için zaten bir kurgu hazırlanıyor.');
    await requireClaude();
    await requireRoom(await unseenOf(projectId, footage));
    const edit: StoredEdit = {
      ...{ id: createId(), number: (edits[0]?.number ?? 0) + 1, status: 'queued', brief, isChange },
      ...{ createdAt: now(), startedAt: null, finishedAt: null, events: [], warnings: [], error: null, result: null, cost: null },
      ...{ stage: null, attempts: 0, requests: [], labels: {}, exportId: null },
    };
    await mkdir(paths.edit(projectId, edit.id), { recursive: true });
    await enqueue(projectId, edit);
    return toEdit(projectId, edit, []);
  });
}

/** Goes on where the work stopped: a film that exists already is only rendered again. */
export async function retryEdit(projectId: string, editId: string): Promise<EditJob> {
  return withLock(editsLock(projectId), async () => {
    const edits = await storedEdits(projectId);
    const edit = edits.find(({ id }) => id === editId) ?? (await requireEdit(projectId, editId));
    if (edit.status !== 'failed') return toEdit(projectId, edit, await listExports(projectId));
    if (edits.some(isOpen)) throw new HttpError(409, 'edit_running', 'Bu proje için zaten bir kurgu hazırlanıyor.');
    if (!(await readJson<Film>(filmFile(projectId, editId)))) await requireClaude();
    const next: StoredEdit = { ...edit, status: 'queued', stage: null, attempts: 0, error: null, startedAt: null, finishedAt: null };
    await enqueue(projectId, next);
    return toEdit(projectId, next, []);
  });
}

/** Stops an edit that is being made. A finished one goes away together with its video, but its timeline stays. */
export async function deleteEdit(projectId: string, editId: string): Promise<void> {
  await requireEdit(projectId, editId);
  await queue.instead(editKey(projectId, editId), async () => {
    const edit = await readJson<StoredEdit>(editFile(projectId, editId));
    if (edit?.exportId) await deleteVideo(projectId, edit.exportId);
    await removeFolder(paths.edit(projectId, editId));
  });
}

/** Somebody may have deleted it before. */
async function deleteVideo(projectId: string, exportId: string): Promise<void> {
  await deleteExport(projectId, exportId).catch((error: unknown) => {
    if (!(error instanceof HttpError && error.status === 404)) throw error;
  });
}

/** Stops the AI and runs a task that removes its work. Whoever is just starting an edit is let through first. */
export const withoutEdits = <T>(projectId: string, task: () => Promise<T>): Promise<T> =>
  withLock(editsLock(projectId), () => queue.instead(projectId, task));

/** Waits until every edit has been handled. */
export const editsIdle = (): Promise<void> => queue.idle();

/** Resolves once the record is written down. Does nothing when the edit is queued already. */
async function enqueue(projectId: string, stored: StoredEdit): Promise<void> {
  const file = editFile(projectId, stored.id);
  const key = editKey(projectId, stored.id);
  if (queue.has(key)) return;
  const isWritten = writeJson(file, stored);
  queue.add(key, async (signal) => {
    const running = new Running(file, stored);
    active.set(key, running);
    try {
      await isWritten;
      await running.change({ status: 'working', attempts: stored.attempts + 1, startedAt: now() });
      await makeVideo(projectId, running, signal);
      await running.end({ status: 'done' });
      // The project has its own copies of whatever plays in the film.
      await remove(path.join(paths.edit(projectId, stored.id), 'sounds'));
    } catch (error) {
      // Cancelled means deleted: whoever asked for it removes the folder.
      if (signal.aborted) return;
      if (!(error instanceof HttpError)) console.error(`Edit ${key} failed`, error);
      await running.end({ status: 'failed', stage: running.moment?.stage ?? null, error: explain(error) });
    } finally {
      await running.written();
      active.delete(key);
    }
  });
  await isWritten;
}

function explain(error: unknown): EditError {
  if (error instanceof HttpError) {
    const { detail } = error.details;
    return { message: error.message, detail: typeof detail === 'string' ? detail : null };
  }
  const message = knownCause(error) ?? HOST.words.editFailed;
  return { message, detail: null };
}

/* ------------------------------------------------------------------ */
/* The work                                                            */
/* ------------------------------------------------------------------ */

async function makeVideo(projectId: string, running: Running, signal: AbortSignal): Promise<void> {
  const file = filmFile(projectId, running.edit.id);
  if (!(await readJson<Film>(file))) {
    running.note({ events: [], warnings: [] });
    const footage = await footageReady(projectId, running, signal);
    await footageUpright(projectId, footage, running, signal);
    await footageAnalysed(projectId, running, signal);
    await makeFilm(projectId, footage, running, signal);
  }
  const film = (await readJson<Film>(file))!;
  running.at('rendering', { step: 'preparing' });
  await running.change({ result: film.result });
  await addSounds(projectId, film.sounds, signal);
  const document = await putOnTimeline(projectId, running.edit, film);
  await renderVideo(projectId, running, document, signal);
}

/** Waits for files that are still on their way or being prepared. */
async function filesPrepared(projectId: string, running: Running, signal: AbortSignal): Promise<void> {
  for (;;) {
    // Listing them also starts work again that a restart interrupted.
    const footage = (await listAssets(projectId)).filter(({ made, status }) => !made && status !== 'failed');
    if (!footage.some(isPending)) return;
    const parts = footage.map(({ status, progress }) => (status === 'ready' ? 1 : status === 'processing' ? 0.5 + progress / 2 : progress / 2));
    running.at('preparing', { fraction: parts.reduce((sum, part) => sum + part, 0) / parts.length });
    await sleep(POLL, undefined, { signal });
  }
}

/** Returns the ids of the files that can be used. */
async function footageReady(projectId: string, running: Running, signal: AbortSignal): Promise<Set<string>> {
  await filesPrepared(projectId, running, signal);
  const footage = (await listAssets(projectId)).filter(({ made }) => !made);
  for (const { name, status, error } of footage) {
    if (status === 'failed') running.warn(`“${name}” kullanılamadı. ${error ?? ''}`.trim());
  }
  const usable = footage.filter(({ status }) => status === 'ready');
  if (!usable.some(({ kind }) => kind !== 'audio')) {
    throw new HttpError(409, 'no_footage', 'Kurgulanabilecek bir video ya da fotoğraf kalmadı.');
  }
  return new Set(usable.map(({ id }) => id));
}

/** Turns footage that was recorded on its side, once and before anybody looks at it more closely. */
async function footageUpright(projectId: string, usable: ReadonlySet<string>, running: Running, signal: AbortSignal): Promise<void> {
  // Whoever put a file on a timeline knows how it lies.
  const known = await playedAnywhere(projectId);
  const assets = (await listStoredAssets(projectId)).filter(({ id, isOriented }) => usable.has(id) && !isOriented && !known.has(id));
  const labels = labelAll(assets);
  const recordings = assets.flatMap((asset) => {
    const file = fileOf(toRecord(projectId, asset, labels[asset.id]!));
    return file ? [{ id: asset.id, label: labels[asset.id]!, file }] : [];
  });
  if (recordings.length === 0) return;
  running.at('preparing', { step: 'orienting' });

  const [tools] = await toolchains();
  if (!tools) throw new Error('No usable FFmpeg was found');
  const claude = new Claude({ model: config.claudeModel, signal });
  let turns: Map<string, QuarterTurns>;
  try {
    turns = await findTurns(recordings, { claude, tools, signal, parallel: config.claudeConcurrency });
  } catch (error) {
    if (error instanceof ClaudeError) throw new HttpError(502, 'claude_failed', error.message, { detail: error.details });
    throw error;
  } finally {
    running.note({ cost: sumOf(running.edit.cost, claude.cost.total) });
  }
  for (const { id } of recordings) {
    const turn = turns.get(id);
    if (turn) await turnAsset(projectId, id, turn);
    else await updateAsset(projectId, id, { isOriented: true });
  }
  if (turns.size === 0) return;
  await filesPrepared(projectId, running, signal);
  for (const { id, status } of await listStoredAssets(projectId)) {
    if (!turns.has(id) || status !== 'failed') continue;
    // Its files from before are still there, and better than nothing.
    await turnAsset(projectId, id, 0);
    turns.delete(id);
  }
  if (turns.size > 0) running.tell({ kind: 'turned', assetIds: [...turns.keys()] });
}

async function playedAnywhere(projectId: string): Promise<Set<string | null>> {
  const { current, kept, films } = await timelinesOf(projectId);
  const documents = [current, ...kept, ...films.map(({ film }) => film.document)];
  return new Set(documents.flatMap(({ tracks }) => tracks.flatMap(({ clips }) => clips.map(assetOf))));
}

async function footageAnalysed(projectId: string, running: Running, signal: AbortSignal): Promise<void> {
  running.at('analysing');
  await retryAnalysis(projectId);
  await analysisFinished(projectId, {
    signal,
    onProgress: ({ stage, fraction }) => running.at('analysing', { step: stage, fraction: stage === 'waiting' ? null : fraction }),
  });
  for (const { name, measured, heard } of await listStoredAssets(projectId)) {
    if (measured?.problem) running.warn(`“${name}” çözümlenemedi. ${measured.problem}`);
    // The reason is mostly the same for all of them.
    else if (heard?.problem) running.warn(`Konuşmalar yazıya dökülemedi. ${heard.problem}`);
  }
}

/** Files that were added after the work began are not part of the film. */
async function makeFilm(projectId: string, usable: ReadonlySet<string>, running: Running, signal: AbortSignal): Promise<void> {
  running.at('watching');
  const { edit } = running;
  // Read as late as possible, because somebody may be working on the timeline.
  const { document, editId } = await getProject(projectId);
  const isChange = edit.isChange && documentDuration(document) > 0;
  const before = isChange && editId ? await filmOf(projectId, editId) : null;

  const assets = await listStoredAssets(projectId);
  const played = new Set(isChange ? [...document.tracks.flatMap(({ clips }) => clips.map(assetOf)), ...Object.keys(before?.film.music ?? {})] : []);
  const footage = assets.filter(({ id }) => usable.has(id));
  const music = assets.filter(({ id, made, status }) => made === 'music' && status === 'ready' && played.has(id));
  const labels = labelAll([...footage, ...music], before?.edit.labels);
  const requests = before ? [...before.edit.requests, before.edit.brief.request] : [];
  await running.change({ requests });

  const recordOf = (asset: StoredAsset) => toRecord(projectId, asset, labels[asset.id]!);
  const job: DirectJob = {
    directory: paths.edit(projectId, edit.id),
    ...{ brief: edit.brief, language: LANGUAGE, footage: footage.map(recordOf), music: music.map(recordOf) },
    earlier: isChange ? { document, version: before?.film ?? null, requests } : null,
    ...{ model: config.claudeModel, effort: config.claudeEffort, pictures: config.claudePictures, parallel: config.claudeConcurrency },
    browserExecutable: config.renderBrowser,
  };
  await direct(job, running, signal);

  const film = (await readJson<Film>(filmFile(projectId, edit.id)))!;
  // A piece that took the place of another one also took over its name.
  const composed = new Set(Object.values(film.music));
  const others = Object.entries(labels).filter(([, label]) => !composed.has(label));
  await running.change({ labels: { ...Object.fromEntries(others), ...film.music } });
}

/** Null when there is none yet, or it was deleted. */
async function filmOf(projectId: string, editId: string): Promise<{ edit: StoredEdit; film: Film } | null> {
  const [edit, film] = await Promise.all([
    readJson<StoredEdit>(editFile(projectId, editId)),
    readJson<Film>(filmFile(projectId, editId)),
  ]);
  return edit && film && { edit, film };
}

async function direct(job: DirectJob, running: Running, signal: AbortSignal): Promise<void> {
  const spent = running.edit.cost;
  const problems: EditError[] = [];
  const onReport = (report: DirectReport) => {
    if (report.type === 'moment') running.moment = report.moment;
    else if (report.type === 'news') running.tell(report.news);
    else if (report.type === 'warning') running.warn(report.text);
    else if (report.type === 'cost') running.note({ cost: sumOf(spent, report.cost) });
    else problems.push(report.error);
  };
  try {
    await runInProcess<DirectJob, DirectReport>('director-worker', job, { signal, onReport });
  } catch (error) {
    const [problem] = problems;
    if (problem && !signal.aborted) throw new HttpError(502, 'claude_failed', problem.message, { detail: problem.detail });
    throw error;
  }
}

/** What was spent before counts as well. */
function sumOf(a: Cost | null, b: Cost): Cost {
  if (!a) return b;
  const dollars = a.dollars === null || b.dollars === null ? null : a.dollars + b.dollars;
  return { requests: a.requests + b.requests, input: a.input + b.input, output: a.output + b.output, dollars };
}

/** Returns the film as it is on the timeline, with the name that the project has. */
async function putOnTimeline(projectId: string, { id }: StoredEdit, film: Film): Promise<ProjectDocument> {
  const project = await getProject(projectId);
  // It is there already when only the video is made again. Then it may have been corrected by hand.
  if (project.editId === id) return { ...film.document, name: project.document.name };
  const { document } = await replaceDocument(projectId, async (current) => {
    const before = current.editId ? await readJson<StoredEdit>(editFile(projectId, current.editId)) : null;
    // A name that somebody chose stays.
    const isChosen = ![UNNAMED, before?.result?.title].includes(current.document.name);
    await keepTimeline(projectId, current);
    return { document: { ...film.document, name: isChosen ? current.document.name : film.result.title }, editId: id };
  });
  return document;
}

async function renderVideo(projectId: string, running: Running, document: ProjectDocument, signal: AbortSignal): Promise<void> {
  if (running.edit.exportId) await deleteVideo(projectId, running.edit.exportId);
  const { id } = await createExport(projectId, { document, ...VIDEO });
  try {
    await running.change({ exportId: id });
    for (;;) {
      const { status, stage, progress, error } = await getExport(projectId, id);
      if (status === 'done') return;
      if (status === 'failed') throw new HttpError(500, 'render_failed', error ?? 'Video oluşturulamadı.');
      running.at('rendering', { step: stage ?? 'waiting', fraction: stage ? progress : null });
      await sleep(POLL, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) await deleteVideo(projectId, id);
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Timelines                                                           */
/* ------------------------------------------------------------------ */

async function isFilmOf(projectId: string, editId: string | null, document: ProjectDocument): Promise<boolean> {
  const film = editId ? await readJson<Film>(filmFile(projectId, editId)) : null;
  return film !== null && fingerprintOf(film.document) === fingerprintOf(document);
}

/** Every timeline of a project: the one it has now, what was put aside, and the films of the AI. */
async function timelinesOf(projectId: string) {
  const [project, kept, films] = await Promise.all([
    getProject(projectId),
    keptTimelines(projectId),
    listDirectory(paths.edits(projectId)).then((ids) => Promise.all(ids.map((id) => filmOf(projectId, id)))),
  ]);
  return { current: project.document, kept: kept.map(({ document }) => document), films: films.filter((film) => film !== null) };
}

/** Where a file plays, for whoever is about to delete it. */
export async function usesOf(projectId: string, assetId: string): Promise<AssetUses> {
  await readAsset(projectId, assetId);
  const { current, kept, films } = await timelinesOf(projectId);
  return {
    timeline: usesAsset(current, assetId),
    versions: films
      .filter(({ film }) => usesAsset(film.document, assetId))
      .map(({ edit }) => edit.number)
      .toSorted((a, b) => a - b),
    kept: kept.filter((document) => usesAsset(document, assetId)).length,
  };
}

/** The newest first. */
async function keptTimelines(projectId: string): Promise<StoredTimeline[]> {
  const files = (await listDirectory(paths.kept(projectId))).filter((name) => name.endsWith('.json'));
  const kept = await Promise.all(files.map((name) => readJson<StoredTimeline>(path.join(paths.kept(projectId), name))));
  return kept.filter((timeline) => timeline !== null).toSorted((a, b) => b.at.localeCompare(a.at));
}

/** Puts a timeline aside before another one takes its place, unless it can be had again anyway. */
async function keepTimeline(projectId: string, { document, editId = null }: StoredProject): Promise<void> {
  if (documentDuration(document) === 0 || (await isFilmOf(projectId, editId, document))) return;
  const fingerprint = fingerprintOf(document);
  if ((await keptTimelines(projectId)).some((kept) => fingerprintOf(kept.document) === fingerprint)) return;
  const timeline: StoredTimeline = { id: createId(), at: now(), editId, document };
  await mkdir(paths.kept(projectId), { recursive: true });
  await writeJson(paths.keptFile(projectId, timeline.id), timeline);
}

/** Brings back the film of an edit, or a timeline that was put aside. */
export async function restoreTimeline(projectId: string, wanted: { edit: string } | { kept: string }): Promise<StoredProject> {
  refuseWhileEditing(projectId);
  const found =
    'edit' in wanted
      ? await readJson<Film>(filmFile(projectId, wanted.edit))
      : await readJson<StoredTimeline>(paths.keptFile(projectId, wanted.kept));
  if (!found) throw new HttpError(404, 'version_not_found', 'Bu sürüm bulunamadı. Silinmiş olabilir.');
  const editId = 'edit' in wanted ? wanted.edit : (found as StoredTimeline).editId;

  // Media may have been deleted since.
  const present = new Set((await listStoredAssets(projectId)).map(({ id }) => id));
  const used = new Set(found.document.tracks.flatMap(({ clips }) => clips.map(assetOf)));
  const gone = [...used].filter((id) => id !== null && !present.has(id)) as string[];
  const document = gone.reduce((rest, id) => removeAssetClips(rest, id), documentSchema.parse(found.document));
  return replaceDocument(projectId, async (current) => {
    await keepTimeline(projectId, current);
    return { document: { ...document, name: current.document.name }, editId };
  });
}
