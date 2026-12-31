import { isPlayingClip } from '../core/document.ts';
import { soundLevel, soundPieces, speechIntervals, speechRanges } from '../core/sound.ts';
import { clamp } from '../core/time.ts';
import { mediaOf, type Compiled } from './compile.ts';

/** How loud everything in the film is, worked out from what was measured in the sources. */

/** Loudness in dB of an item of the plan. */
export interface Layer {
  id: string;
  level: number;
}

interface Track {
  /** Item of the plan. */
  id: string;
  /** Frame of the first sample. */
  from: number;
  /** Power of every sample. */
  power: Float64Array;
}

/** Samples in a second. */
const RATE = 10;
/** Quieter than this cannot be heard next to anything else. */
export const SILENT = -60;

const decibels = (power: number) => 10 * Math.log10(power + 1e-12);

export class Mix {
  readonly #tracks: Track[] = [];
  /** Frames for each sample. */
  readonly #step: number;

  constructor({ document, items, sources }: Compiled) {
    const { fps } = document.settings;
    this.#step = fps / RATE;
    const byAsset = new Map([...sources.values()].map((source) => [source.assetId, source]));
    // The same ranges as in the preview and the export, so music goes down here where it does there.
    const speech = Object.fromEntries([...byAsset].map(([assetId, { listening }]) => [assetId, speechRanges(listening?.lines ?? [])]));
    const spoken = speechIntervals(document, speech);
    for (const piece of soundPieces(document, mediaOf(sources))) {
      const { clip, from, until } = piece;
      const measured = byAsset.get(clip.assetId)?.analysis?.sound;
      if (!measured || !isPlayingClip(clip)) continue;
      const first = Math.ceil(from / this.#step);
      const power = new Float64Array(Math.max(0, Math.ceil(until / this.#step) - first));
      for (let index = 0; index < power.length; index += 1) {
        const frame = (first + index) * this.#step;
        const second = (clip.sourceStart + (frame - clip.start) * clip.speed) / fps;
        const level = measured.level[clamp(Math.floor(second / measured.step), 0, measured.level.length - 1)] ?? SILENT * 2;
        power[index] = 10 ** (level / 10) * soundLevel(piece, frame, spoken, fps) ** 2;
      }
      this.#tracks.push({ id: items[clip.id]!, from: first, power });
    }
  }

  /** Average loudness of every item that can be heard between two frames, the loudest first. */
  layers(from: number, until: number): Layer[] {
    const [first, last] = this.#samples(from, until);
    const sums = new Map<string, number>();
    for (const { id, from: start, power } of this.#tracks) {
      for (let index = Math.max(first, start); index < Math.min(last, start + power.length); index += 1) {
        sums.set(id, (sums.get(id) ?? 0) + power[index - start]!);
      }
    }
    return [...sums]
      .map(([id, sum]) => ({ id, level: decibels(sum / (last - first)) }))
      .filter(({ level }) => level > SILENT)
      .toSorted((a, b) => b.level - a.level);
  }

  /** Average loudness of everything together. */
  total(from: number, until: number): number {
    return decibels(this.layers(from, until).reduce((sum, { level }) => sum + 10 ** (level / 10), 0));
  }

  /** Stretches in which nothing can be heard, in frames. */
  silences(end: number, shortest: number): Array<{ from: number; until: number }> {
    const count = Math.ceil(end / this.#step);
    const power = new Float64Array(count);
    for (const track of this.#tracks) {
      for (const [index, value] of track.power.entries()) if (track.from + index < count) power[track.from + index]! += value;
    }
    const found: Array<{ from: number; until: number }> = [];
    let since: number | null = null;
    for (let index = 0; index <= count; index += 1) {
      const isSilent = index < count && decibels(power[index]!) < SILENT;
      if (isSilent) since ??= index;
      else if (since !== null) {
        const stretch = { from: Math.round(since * this.#step), until: Math.min(end, Math.round(index * this.#step)) };
        if (stretch.until - stretch.from >= shortest) found.push(stretch);
        since = null;
      }
    }
    return found;
  }

  #samples(from: number, until: number): [number, number] {
    const first = Math.ceil(from / this.#step - 1e-6);
    return [first, Math.max(first + 1, Math.ceil(until / this.#step - 1e-6))];
  }
}
