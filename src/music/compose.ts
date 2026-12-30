import path from 'node:path';
import { ANALYSIS_VERSION, type Analysis } from '../core/analysis.ts';
import { createId } from '../core/ids.ts';
import { clamp } from '../core/time.ts';
import type { FootageRecord } from '../director/footage.ts';
import type { Source } from '../director/source.ts';
import { readJson, writeJson } from '../server/files.ts';
import { RATE } from './dsp.ts';
import { METERS } from './pattern.ts';
import { perform, type Performance } from './perform.ts';
import { record, type Recorded } from './record.ts';
import { saveSound } from './save.ts';
import type { Score } from './score.ts';

/** What a later edit has to know to go on with a piece. */
interface Notes {
  score: Score;
  /** What came out, for the composer. */
  report: string;
}

/**
 * Music that was written for a film. For the rest of the program it is a sound
 * file whose beats are known exactly.
 */
export interface Composition extends Source, Notes {
  /** Holds the recording as `original`, and everything that is known about it. */
  directory: string;
}

/** Sections that are this many dB quieter than the loudest one have no energy left. */
const QUIETEST = 18;
const STEP = 0.1;

/** Plays a score and writes the recording into a new folder below `into`. */
export async function compose(score: Score, { label, into, signal }: { label: string; into: string; signal: AbortSignal }): Promise<Composition> {
  const performance = perform(score);
  const recorded = await record(performance, { signal });
  const energy = energyOf(recorded);
  const [assetId, analysis] = [createId(), analysisOf(performance, recorded, energy)];
  const notes: Notes = { score, report: reportOf(performance, recorded, energy) };
  const directory = await saveSound(into, { assetId, analysis }, recorded.samples);
  await writeJson(path.join(directory, 'composition.json'), notes);
  return {
    ...{ label, assetId, name: score.title, kind: 'audio', directory },
    media: { kind: 'audio', duration: recorded.seconds, hasAudio: true, width: 0, height: 0, fps: 0 },
    ...{ analysis, listening: null, ...notes },
  };
}

/** A piece of an earlier edit. Null when nobody knows its score. */
export async function loadComposition({ id, label, kind, media, directory }: FootageRecord): Promise<Composition | null> {
  const [notes, analysis] = await Promise.all([
    readJson<Notes>(path.join(directory, 'composition.json')),
    readJson<Analysis>(path.join(directory, 'analysis.json')),
  ]);
  return notes && { label, assetId: id, name: notes.score.title, kind, directory, media, analysis, listening: null, ...notes };
}

function energyOf({ loudness }: Recorded): number[] {
  const loudest = Math.max(...loudness.map((value) => value ?? Number.NEGATIVE_INFINITY));
  return loudness.map((value) => (value === null ? 0 : Math.round(clamp(1 + (value - loudest) / QUIETEST, 0, 1) * 100) / 100));
}

function analysisOf({ score, beats, beatsPerBar, sections }: Performance, { samples }: Recorded, energy: number[]): Analysis {
  const level: number[] = [];
  const window = RATE * STEP * 2;
  for (let from = 0; from < samples.length; from += window) {
    let sum = 0;
    const end = Math.min(samples.length, from + window);
    for (let index = from; index < end; index += 1) sum += samples[index]! ** 2;
    level.push(Math.max(-90, Math.round(10 * Math.log10(sum / (end - from) + 1e-12))));
  }
  return {
    version: ANALYSIS_VERSION,
    picture: null,
    sound: { step: STEP, level, floor: -90, peaks: [] },
    music: {
      tempo: score.tempo,
      confidence: 1,
      beats,
      firstDownbeat: 0,
      beatsPerBar,
      sections: sections.map(({ start, end }, index) => ({ start, end, energy: energy[index]! })),
    },
  };
}

function reportOf({ score, bar, sections, seconds, remarks }: Performance, recorded: Recorded, energy: number[]): string {
  const bars = sections.reduce((sum, section) => sum + section.bars, 0);
  return [
    `"${score.title}": ${bars} bars of ${score.meter} at ${score.tempo} beats per minute. Its last bar ends at ${seconds.toFixed(2)} s, the last notes have died away at ${recorded.seconds.toFixed(1)} s.`,
    `A bar lasts ${bar.toFixed(3)} s, a beat ${(60 / score.tempo).toFixed(3)} s${METERS[score.meter].length % 1 === 0 ? '' : ', the last one of a bar half as long again'}.`,
    ...sections.map((section, index) => {
      const last = section.bar + section.bars - 1;
      const place = section.bars === 1 ? `bar ${section.bar}` : `bars ${section.bar}–${last}`;
      return `- ${section.name}: ${place}, ${section.start.toFixed(2)}–${section.end.toFixed(2)} s, energy ${Math.round(energy[index]! * 100)}%`;
    }),
    ...(remarks.length > 0 ? ['Worth a look:', ...remarks.map((remark) => `- ${remark}`)] : []),
  ].join('\n');
}
