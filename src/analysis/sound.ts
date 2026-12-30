import type { SoundMeasures } from '../core/analysis.ts';
import { median } from './motion-field.ts';
import { RATE, type SoundFile } from './sound-file.ts';

export const SOUND_STEP = 0.1;
const SILENCE = -90;
const MOST_PEAKS = 24;

export async function measureSound(sound: SoundFile): Promise<SoundMeasures> {
  const level: number[] = [];
  for await (const block of sound.blocks(RATE * SOUND_STEP)) {
    let sum = 0;
    for (const sample of block) sum += sample * sample;
    level.push(Math.max(SILENCE, Math.round(10 * Math.log10(sum / block.length + 1e-12))));
  }
  const audible = level.filter((value) => value > SILENCE).toSorted((a, b) => a - b);
  return { step: SOUND_STEP, level, floor: audible[Math.floor(audible.length * 0.1)] ?? SILENCE, peaks: peaksOf(level) };
}

/** Moments that are much louder than the second before them: a bang, a splash, a shout. */
export function peaksOf(level: number[]): SoundMeasures['peaks'] {
  const peaks: SoundMeasures['peaks'] = [];
  for (let index = 1; index < level.length; index += 1) {
    const value = level[index]!;
    if (value < -40 || value < (level[index + 1] ?? SILENCE) || value <= level[index - 1]! - 1) continue;
    const before = level.slice(Math.max(0, index - 11), Math.max(1, index - 1));
    const rise = value - Math.max(-60, median(before));
    if (rise >= 10) peaks.push({ at: Math.round(index * SOUND_STEP * 10) / 10, rise: Math.round(rise) });
  }
  const strongest: SoundMeasures['peaks'] = [];
  for (const peak of peaks.toSorted((a, b) => b.rise - a.rise)) {
    if (strongest.length === MOST_PEAKS) break;
    if (strongest.every(({ at }) => Math.abs(at - peak.at) > 0.8)) strongest.push(peak);
  }
  return strongest;
}
