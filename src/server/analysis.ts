import { access } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { ANALYSIS_VERSION } from '../core/analysis.ts';
import type { SpeechRange } from '../core/sound.ts';
import type { AnalysisJob, AnalysisReport, AnalysisSource, AnalysisStage } from '../worker/messages.ts';
import { listStoredAssets, mediaFile, updateAsset, type StoredAsset } from './asset-store.ts';
import { config } from './config.ts';
import { paths } from './paths.ts';
import { JobQueue } from './queue.ts';
import { singleton } from './singleton.ts';
import { runInProcess } from './worker-process.ts';

/**
 * Footage is analysed as soon as it is there, while people are still
 * describing the video they want. All sources of a project that are waiting go
 * into one process, because the speech models take a while to load.
 */

export interface AnalysisProgress {
  stage: AnalysisStage | 'waiting';
  fraction: number;
  /** The asset that is being worked on, when there is a single one. */
  assetId: string | null;
}

// Speech recognition uses every core and a lot of memory.
const queue = singleton('analysis-queue', () => new JobQueue(() => 1));
const progress = singleton('analysis-progress', () => new Map<string, AnalysisProgress>());

const isStale = (record: { version: number } | undefined) => record?.version !== ANALYSIS_VERSION;

/** Which way things move, for example, is only true for a picture as long as nobody turns it. */
const isUnmeasured = ({ measured, prepared }: StoredAsset) => isStale(measured) || (measured?.turn ?? 0) !== (prepared?.turn ?? 0);
const isUnheard = ({ heard }: StoredAsset) =>
  config.transcriber !== null && (isStale(heard) || heard?.model !== config.transcriber);

/** Pictures without movement and sound have nothing to measure. */
export const needsAnalysis = (asset: StoredAsset): boolean =>
  asset.status === 'ready' && asset.kind !== 'image' && !asset.made && (isUnmeasured(asset) || isUnheard(asset));

function toSource(projectId: string, asset: StoredAsset): AnalysisSource | null {
  const { id, kind, prepared } = asset;
  if (!prepared || !needsAnalysis(asset)) return null;
  return {
    ...{ id, kind, measure: isUnmeasured(asset), listen: isUnheard(asset) },
    directory: paths.asset(projectId, id),
    media: prepared.media,
    turn: prepared.turn ?? 0,
    picture: prepared.picture && mediaFile(projectId, asset, prepared.picture),
    sound: prepared.hasAudioFile ? mediaFile(projectId, asset, 'audio.m4a') : null,
  };
}

/** Whether the files of a source were replaced since, because somebody turned its picture. */
const isGone = ({ picture, sound }: AnalysisSource): Promise<boolean> =>
  access((picture ?? sound)!).then(
    () => false,
    () => true,
  );

/** Analyses whatever has not been analysed yet. Costs nothing when everything has. */
export function requestAnalysis(projectId: string): void {
  queue.add(projectId, (signal) => analyse(projectId, signal), { again: true });
}

/** Crashes in a row after which the rest is given up as well. */
const MAX_CRASHES = 2;

async function analyse(projectId: string, signal: AbortSignal): Promise<void> {
  for (let crashes = 0; ; crashes += 1) {
    const transcriber = config.transcriber;
    const assets = await listStoredAssets(projectId);
    const sources = assets.map((asset) => toSource(projectId, asset)).filter((source) => source !== null);
    if (sources.length === 0) return;
    const hasFinished = await runBatch(projectId, { sources, models: config.modelDir, transcriber }, crashes, signal);
    if (hasFinished) return;
  }
}

/** Resolves to false when the process broke down and there may be something left to do. */
async function runBatch(projectId: string, job: AnalysisJob, crashes: number, signal: AbortSignal): Promise<boolean> {
  const version = ANALYSIS_VERSION;
  const { sources, transcriber } = job;
  const toMeasure = new Set(sources.filter(({ measure }) => measure).map(({ id }) => id));
  const toHear = new Set(sources.filter(({ listen }) => listen).map(({ id }) => id));
  const writes: Array<Promise<unknown>> = [];
  const byId = new Map(sources.map((source) => [source.id, source]));
  const write = async (id: string, problem: string | null, change: Partial<StoredAsset>) => {
    // A file that was not there any more has no problem. The new one is analysed next.
    if (problem === null || !(await isGone(byId.get(id)!))) await updateAsset(projectId, id, change);
  };
  const measured = (id: string, problem: string | null) => {
    if (toMeasure.delete(id)) writes.push(write(id, problem, { measured: { version, problem, turn: byId.get(id)!.turn } }));
  };
  const heard = (id: string, problem: string | null, speech?: SpeechRange[]) => {
    if (!toHear.delete(id) || transcriber === null) return;
    writes.push(write(id, problem, { heard: { version, problem, model: transcriber }, ...(speech && { speech }) }));
  };

  let busyWith: string | null = null;
  try {
    await runInProcess<AnalysisJob, AnalysisReport>('analysis-worker', job, {
      signal,
      // Lets the process give back the memory of one speech model before it loads the next.
      execArgv: ['--expose-gc'],
      onReport: (report) => {
        if (report.type === 'progress') {
          const { stage, fraction, id } = report;
          busyWith = id;
          progress.set(projectId, { stage, fraction, assetId: id });
        } else if (report.type === 'measured') measured(report.id, report.problem);
        else heard(report.id, report.problem, report.problem === null ? report.speech : undefined);
      },
    });
    return true;
  } catch (error) {
    if (signal.aborted) return true;
    console.error(`Analysing ${projectId} failed`, error);
    // Only the source that was being worked on is given up, so it cannot stop the others for good.
    const problem = 'Bu dosya çözümlenirken beklenmeyen bir hata oluştu.';
    const isKnown = busyWith !== null && (toMeasure.has(busyWith) || toHear.has(busyWith));
    const lost = isKnown && crashes < MAX_CRASHES ? [busyWith!] : [...toMeasure, ...toHear];
    for (const id of lost) {
      measured(id, problem);
      heard(id, problem);
    }
    return false;
  } finally {
    progress.delete(projectId);
    await Promise.all(writes);
  }
}

/** Forgets why sources could not be analysed, and tries them again. */
export async function retryAnalysis(projectId: string): Promise<void> {
  for (const { id, measured, heard } of await listStoredAssets(projectId)) {
    if (measured?.problem) await updateAsset(projectId, id, { measured: undefined });
    if (heard?.problem) await updateAsset(projectId, id, { heard: undefined });
  }
  requestAnalysis(projectId);
}

/** Null while nothing is being analysed. */
export const analysisProgress = (projectId: string): AnalysisProgress | null =>
  progress.get(projectId) ?? (queue.has(projectId) ? { stage: 'waiting', fraction: 0, assetId: null } : null);

/** Waits until all footage of a project has been analysed. */
export async function analysisFinished(
  projectId: string,
  { signal, onProgress }: { signal: AbortSignal; onProgress: (progress: AnalysisProgress) => void },
): Promise<void> {
  requestAnalysis(projectId);
  for (;;) {
    const current = analysisProgress(projectId);
    if (current === null) return;
    onProgress(current);
    await sleep(400, undefined, { signal });
  }
}

/** Stops the analysis of a project and runs a task that removes files of it. */
export const withoutAnalysis = <T>(projectId: string, task: () => Promise<T>): Promise<T> => queue.instead(projectId, task);

export const analysisIdle = (): Promise<void> => queue.idle();
