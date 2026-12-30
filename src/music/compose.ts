import { writeFile } from 'node:fs/promises';
import { ANALYSIS_VERSION, type Analysis } from '../core/analysis.ts';
import { createId } from '../core/ids.ts';
import { clamp } from '../core/time.ts';
import type { Source } from '../director/source.ts';
import { RATE } from './dsp.ts';
import { METERS } from './pattern.ts';
import { perform, type Performance } from './perform.ts';
import { record, waveFile, type Recorded } from './record.ts';
import type { Score } from './score.ts';

/** Music that was written for a film. For the rest of the program it is a sound file whose beats are known exactly. */
export interface Composition extends Source {
  score: Score;
  /** The recording, a WAV file. */
  file: string;
  /** For the composer: what came out. */
  report: string;
}

/** Sections that are this many dB quieter than the loudest one have no energy left. */
const QUIETEST = 18;
const STEP = 0.1;

export async function compose(score: Score, { label, file, signal }: { label: string; file: string; signal: AbortSignal }): Promise<Composition> {
  const performance = perform(score);
  const recorded = await record(performance, { signal });
  await writeFile(file, waveFile(recorded.samples), { signal });
  const energy = energyOf(recorded);
  return {
    label,
    assetId: createId(),
    name: score.title,
    kind: 'audio',
    media: { kind: 'audio', duration: recorded.seconds, hasAudio: true, width: 0, height: 0, fps: 0 },
    analysis: analysisOf(performance, recorded, energy),
    listening: null,
    score,
    file,
    report: reportOf(label, performance, recorded, energy),
  };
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

function reportOf(label: string, { score, bar, sections, seconds, remarks }: Performance, recorded: Recorded, energy: number[]): string {
  const bars = sections.reduce((sum, section) => sum + section.bars, 0);
  return [
    `${label} "${score.title}" is ready: ${bars} bars of ${score.meter} at ${score.tempo} beats per minute. Its last bar ends at ${seconds.toFixed(2)} s, the last notes have died away at ${recorded.seconds.toFixed(1)} s.`,
    `A bar lasts ${bar.toFixed(3)} s, a beat ${(60 / score.tempo).toFixed(3)} s${METERS[score.meter].length % 1 === 0 ? '' : ', the last one of a bar half as long again'}.`,
    ...sections.map((section, index) => {
      const last = section.bar + section.bars - 1;
      const place = section.bars === 1 ? `bar ${section.bar}` : `bars ${section.bar}–${last}`;
      return `- ${section.name}: ${place}, ${section.start.toFixed(2)}–${section.end.toFixed(2)} s, energy ${Math.round(energy[index]! * 100)}%`;
    }),
    ...(remarks.length > 0 ? ['Worth a look:', ...remarks.map((remark) => `- ${remark}`)] : []),
    `Play it in the film with music: [{"id": "music", "source": "${label}"}].`,
  ].join('\n');
}
