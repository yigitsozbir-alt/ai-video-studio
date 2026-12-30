import { SAMPLE_RATE } from '../worker/loudness.ts';

export const RATE = SAMPLE_RATE;

export type Stereo = readonly [left: Float32Array, right: Float32Array];
export const silence = (length: number): Stereo => [new Float32Array(length), new Float32Array(length)];

export const gainOf = (decibels: number): number => 10 ** (decibels / 20);
export const hertz = (note: number): number => 440 * 2 ** ((note - 69) / 12);
/** Factor per sample with which something dies away to a third within `seconds`. */
export const decayOf = (seconds: number): number => Math.exp(-1 / (Math.max(1e-4, seconds) * RATE));

/** Random numbers that are the same every time, so a score always gives the same recording. */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function seedOf(text: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16_777_619);
  return hash >>> 0;
}

/** Filter with two poles that stays stable while it is being turned. */
export class Filter {
  low = 0;
  band = 0;
  high = 0;
  #first = 0;
  #second = 0;
  #k = 1;
  #a1 = 0;
  #a2 = 0;
  #a3 = 0;

  constructor(cutoff: number, resonance = 0.707) {
    this.set(cutoff, resonance);
  }

  set(cutoff: number, resonance = 0.707): void {
    const g = Math.tan((Math.PI * Math.min(cutoff, RATE * 0.45)) / RATE);
    this.#k = 1 / resonance;
    this.#a1 = 1 / (1 + g * (g + this.#k));
    this.#a2 = g * this.#a1;
    this.#a3 = g * this.#a2;
  }

  /** Afterwards `low`, `band` and `high` hold the three parts of the sound. */
  process(input: number): void {
    const v3 = input - this.#second;
    const v1 = this.#a1 * this.#first + this.#a2 * v3;
    const v2 = this.#second + this.#a2 * this.#first + this.#a3 * v3;
    this.#first = 2 * v1 - this.#first;
    this.#second = 2 * v2 - this.#second;
    this.low = v2;
    this.band = v1;
    this.high = input - this.#k * v1 - v2;
  }
}

/** Takes away everything below a frequency. Filters that stand still are much faster in one piece. */
export function cutLows(sound: Stereo, cutoff: number): void {
  const g = Math.tan((Math.PI * cutoff) / RATE);
  const k = Math.SQRT2;
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  for (const channel of sound) {
    let first = 0;
    let second = 0;
    for (let index = 0; index < channel.length; index += 1) {
      const input = channel[index]!;
      const v3 = input - second;
      const v1 = a1 * first + a2 * v3;
      const v2 = second + a2 * first + a3 * v3;
      first = 2 * v1 - first;
      second = 2 * v2 - second;
      channel[index] = input - k * v1 - v2;
    }
  }
}

/** Correction of the corner of a saw or a square wave, so it does not ring with wrong frequencies. */
export function corner(phase: number, step: number): number {
  if (phase < step) {
    const x = phase / step;
    return x + x - x * x - 1;
  }
  if (phase > 1 - step) {
    const x = (phase - 1) / step;
    return x * x + x + x + 1;
  }
  return 0;
}
