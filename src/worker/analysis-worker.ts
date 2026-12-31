import { rm } from 'node:fs/promises';
import path from 'node:path';
import { ModelError, fetchModels } from '../analysis/models.ts';
import { measureMusic } from '../analysis/music.ts';
import { measurePicture } from '../analysis/picture.ts';
import { EventListener, shareOf, type Heard } from '../analysis/sound-events.ts';
import { SoundFile } from '../analysis/sound-file.ts';
import { measureSound } from '../analysis/sound.ts';
import { transcribe, type SpeechSource } from '../analysis/speech.ts';
import type { ReadOptions } from '../analysis/stream.ts';
import { ANALYSIS_VERSION, type Analysis, type Listening, type SoundMeasures, type Transcriber } from '../core/analysis.ts';
import { speechRanges } from '../core/sound.ts';
import { toolchains } from '../server/ffmpeg.ts';
import { readJson, writeJson } from '../server/files.ts';
import { mapLimited } from '../server/parallel.ts';
import { hostJob } from './host.ts';
import type { AnalysisJob, AnalysisReport, AnalysisSource } from './messages.ts';

/** Measures sources and writes down what can be heard in them. */

type Report = (report: AnalysisReport) => void;

hostJob<AnalysisJob, AnalysisReport>(async (job, { signal, report }) => {
  const [tools] = await toolchains();
  if (!tools) throw new Error('No usable FFmpeg was found');
  const options = { tools, signal };
  const wanted = job.sources.filter(({ measure }) => measure);
  const progress = progressOf(wanted, (fraction) => report({ type: 'progress', stage: 'measuring', fraction, id: null }));
  await mapLimited(wanted, 2, async (source) => {
    let problem: string | null = null;
    try {
      await measure(source, options, (fraction) => progress(source, fraction));
    } catch (error) {
      signal.throwIfAborted();
      console.error(`Could not measure ${source.id}:`, error);
      problem = 'Bu dosyanın görüntüsü ya da sesi ölçülemedi.';
    }
    progress(source, 1);
    report({ type: 'measured', id: source.id, problem });
  });
  if (job.transcriber) await listenToAll(job, job.transcriber, options, report);
});

/** Progress of several sources at once, in which long ones count for more. */
function progressOf(sources: AnalysisSource[], onProgress: (fraction: number) => void) {
  const weight = ({ media }: AnalysisSource) => media.duration + 1;
  const total = sources.reduce((sum, source) => sum + weight(source), 0);
  const done = new Map<string, number>();
  return (source: AnalysisSource, fraction: number) => {
    done.set(source.id, fraction * weight(source));
    onProgress([...done.values()].reduce((sum, value) => sum + value, 0) / total);
  };
}

const soundCopy = (source: AnalysisSource) => path.join(source.directory, 'sound.tmp');

async function openSound(source: AnalysisSource, options: ReadOptions): Promise<SoundFile> {
  return SoundFile.extract(path.join(source.directory, 'audio.m4a'), soundCopy(source), options);
}

async function measure(source: AnalysisSource, options: ReadOptions, onProgress: (fraction: number) => void): Promise<void> {
  const { directory, media, hasPicture, hasSound, kind } = source;
  const analysis: Analysis = { version: ANALYSIS_VERSION, picture: null, sound: null, music: null };
  if (hasSound) {
    const sound = await openSound(source, options);
    try {
      analysis.sound = await measureSound(sound);
      if (kind === 'audio') analysis.music = await measureMusic(sound);
    } finally {
      await sound.close();
      await rm(soundCopy(source), { force: true });
    }
  }
  if (hasPicture && kind === 'video') {
    analysis.picture = await measurePicture(path.join(directory, 'preview.mp4'), media, options, onProgress);
  }
  await writeJson(path.join(directory, 'analysis.json'), analysis);
}

/** Songs are listened to for their beat, not for their words. */
const isSong = ({ kind, media }: AnalysisSource, { events }: Heard) =>
  kind === 'audio' && shareOf(events, 'Music', media.duration) > 0.5 && shareOf(events, 'Speech', media.duration) < 0.5;

async function listenToAll(
  { sources: all, models }: AnalysisJob,
  transcriber: Transcriber,
  options: ReadOptions,
  report: Report,
): Promise<void> {
  const { signal } = options;
  const wanted = all.filter(({ listen }) => listen);
  const audible = wanted.filter(({ hasSound }) => hasSound);
  const save = async (source: AnalysisSource, result: Omit<Listening, 'version' | 'model'>) => {
    const listening: Listening = { version: ANALYSIS_VERSION, model: transcriber, ...result };
    await writeJson(path.join(source.directory, 'listening.json'), listening);
    report({ type: 'heard', id: source.id, problem: null, speech: speechRanges(result.lines) });
  };
  for (const source of wanted) if (!source.hasSound) await save(source, { events: [], language: null, lines: [] });
  if (audible.length === 0) return;

  const fetching = (fraction: number) => report({ type: 'progress', stage: 'fetching', fraction, id: null });
  const get = async (names: Parameters<typeof fetchModels>[0]): Promise<string | null> => {
    try {
      await fetchModels(names, { directory: models, signal, onProgress: throttled(fetching) });
      return null;
    } catch (error) {
      if (error instanceof ModelError) return error.message;
      throw error;
    }
  };

  const problem = await get(['events']);
  if (problem !== null) {
    for (const { id } of audible) report({ type: 'heard', id, problem, speech: [] });
    return;
  }

  const listener = new EventListener(models);
  const heard = new Map<AnalysisSource, Heard>();
  const sources: SpeechSource[] = [];
  const open: SoundFile[] = [];
  try {
    for (const [index, source] of audible.entries()) {
      report({ type: 'progress', stage: 'listening', fraction: index / audible.length, id: source.id });
      const sound = await openSound(source, options);
      open.push(sound);
      const result = await listener.listen(sound, signal);
      heard.set(source, result);
      if (result.voices.length === 0 || isSong(source, result)) {
        await save(source, { events: result.events, language: null, lines: [] });
      } else {
        const measured = await readJson<Analysis>(path.join(source.directory, 'analysis.json'));
        const measures: SoundMeasures = measured?.sound ?? (await measureSound(sound));
        sources.push({ id: source.id, sound, voices: result.voices, measures });
      }
    }
    if (sources.length === 0) return;

    const missing = await get([`whisper-${transcriber}`, 'words']);
    if (missing !== null) {
      for (const { id } of sources) report({ type: 'heard', id, problem: missing, speech: [] });
      return;
    }
    const written = await transcribe(sources, {
      models,
      transcriber,
      signal,
      onProgress: (fraction, id) => report({ type: 'progress', stage: 'transcribing', fraction, id }),
    });
    for (const [source, { events }] of heard) {
      const result = written.get(source.id);
      if (result) await save(source, { events, ...result });
    }
  } finally {
    await Promise.all(open.map((sound) => sound.close()));
    await Promise.all(audible.map((source) => rm(soundCopy(source), { force: true })));
  }
}

/** Passes on whole percents only. */
function throttled(onProgress: (fraction: number) => void): (fraction: number) => void {
  let last = -1;
  return (fraction) => {
    const percent = Math.floor(fraction * 100);
    if (percent === last) return;
    last = percent;
    onProgress(percent / 100);
  };
}

