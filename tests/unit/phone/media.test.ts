import fc from 'fast-check';
import type { VideoSample } from 'mediabunny';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { picturesAt, samplesOf } from '../../../src/phone/media/open.ts';
import { Resampler } from '../../../src/phone/media/resampler.ts';
import { Stretcher } from '../../../src/phone/media/stretch.ts';

const wave = (hertz: number, rate: number, length: number) => Float32Array.from({ length }, (_, index) => Math.sin((2 * Math.PI * hertz * index) / rate));

/** How strong one frequency is in a sound. A pure wave with the height 1 gives 1. */
function levelOf(sound: Float32Array, hertz: number, rate: number): number {
  let [real, imaginary] = [0, 0];
  for (let index = 0; index < sound.length; index += 1) {
    const angle = (2 * Math.PI * hertz * index) / rate;
    real += sound[index]! * Math.cos(angle);
    imaginary += sound[index]! * Math.sin(angle);
  }
  return (2 * Math.hypot(real, imaginary)) / sound.length;
}

const joined = (pieces: readonly Float32Array[]) => Float32Array.from(pieces.flatMap((piece) => [...piece]));

/** Cuts a sound into pieces of these lengths, again and again. */
function piecesOf(sound: Float32Array, lengths: readonly number[]): Float32Array[] {
  const pieces: Float32Array[] = [];
  for (let [at, index] = [0, 0]; at < sound.length; index += 1) {
    const length = lengths[index % lengths.length]!;
    pieces.push(sound.subarray(at, at + length));
    at += length;
  }
  return pieces;
}

const lengths = fc.array(fc.integer({ min: 1, max: 5000 }), { minLength: 1, maxLength: 6 });

describe('another sample rate', () => {
  const change = (sound: Float32Array, from: number, to: number, cuts: readonly number[] = [sound.length]) => {
    const resampler = new Resampler(from, to);
    return joined([...piecesOf(sound, cuts).map((piece) => resampler.push(piece)), resampler.end()]);
  };

  it.each([[44_100, 48_000], [24_000, 48_000], [48_000, 16_000], [48_000, 44_100]])('from %i to %i keeps a wave and its place in time', (from, to) => {
    const result = change(wave(440, from, from / 2), from, to);
    expect(result).toHaveLength(to / 2);
    const [start, end] = [to / 10, (to * 4) / 10];
    const wrong = wave(440, to, to / 2).map((value, index) => value - result[index]!);
    expect(Math.max(...wrong.subarray(start, end).map(Math.abs))).toBeLessThan(0.001);
  });

  it('leaves out what the new rate cannot hold', () => {
    const result = change(wave(11_000, 48_000, 24_000), 48_000, 16_000);
    expect(Math.max(...result.subarray(1000, 7000).map(Math.abs))).toBeLessThan(0.001);
  });

  it('does not depend on the pieces in which a sound arrives', () => {
    const sound = wave(300, 44_100, 8000);
    const whole = change(sound, 44_100, 48_000);
    fc.assert(
      fc.property(lengths, (cuts) => {
        expect(change(sound, 44_100, 48_000, cuts)).toEqual(whole);
      }),
      { numRuns: 25 },
    );
  });
});

describe('another speed', () => {
  const RATE = 48_000;
  const play = (sound: Float32Array, speed: number, cuts: readonly number[] = [sound.length]) => {
    const stretcher = new Stretcher(speed, RATE, 1);
    return joined([...piecesOf(sound, cuts).map((piece) => stretcher.push([piece])[0]!), stretcher.end()[0]!]);
  };

  it.each([0.25, 0.5, 0.8, 1.25, 2, 4])('%d keeps the height of a tone', (speed) => {
    const result = play(wave(440, RATE, RATE), speed);
    expect(result).toHaveLength(Math.round(RATE / speed));
    const middle = result.subarray(RATE / 100, result.length - RATE / 20);
    expect(levelOf(middle, 440, RATE)).toBeGreaterThan(0.9);
    expect(levelOf(middle, 440 * speed, RATE)).toBeLessThan(0.05);
  });

  it('does not depend on the pieces in which a sound arrives', () => {
    const sound = Float32Array.from({ length: 12_000 }, (_, index) => Math.sin(index / 20) * Math.sin(index / 700));
    const whole = play(sound, 1.3);
    fc.assert(
      fc.property(lengths, (cuts) => {
        expect(play(sound, 1.3, cuts)).toEqual(whole);
      }),
      { numRuns: 25 },
    );
  });
});

describe('decoders that fail', () => {
  /** A video with ten pictures a second. Its decoders break when they come to one of these seconds for the first time, or every time. */
  class Footage {
    readonly #breaks: number[];
    readonly #isBroken: boolean;
    opened = 0;
    closed = 0;

    constructor(breaks: number[], isBroken = false) {
      this.#breaks = [...breaks];
      this.#isBroken = isBroken;
    }

    #picture(timestamp: number): VideoSample {
      if (this.#breaks.includes(timestamp)) {
        if (!this.#isBroken) this.#breaks.splice(this.#breaks.indexOf(timestamp), 1);
        throw new DOMException('Decoder failure', 'EncodingError');
      }
      const close = () => {
        this.closed += 1;
      };
      return { timestamp, close } as VideoSample;
    }

    async *samples(from = 0, until = Number.POSITIVE_INFINITY) {
      this.opened += 1;
      for (let at = Math.floor(from * 10); at < 10 && at / 10 < until; at += 1) yield this.#picture(at / 10);
    }

    async *samplesAtTimestamps(seconds: number[]) {
      this.opened += 1;
      for (const second of seconds) yield second < 0 ? null : this.#picture(second);
    }
  }

  const read = async (pictures: AsyncIterable<VideoSample | null>) => {
    const seconds: Array<number | null> = [];
    for await (const picture of pictures) seconds.push(picture?.timestamp ?? null);
    return seconds;
  };
  const all = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('do not cost a video its pictures', async () => {
    const footage = new Footage([0, 0.3, 0.9]);
    expect(await read(samplesOf(footage))).toEqual(all);
    expect(footage.opened).toBe(4);
    // What is read a second time is given back at once.
    expect(footage.closed).toBe(2);
  });

  it('do not cost it the few that are wanted', async () => {
    const footage = new Footage([0.5, 0.2, 0.7]);
    expect(await read(picturesAt(footage, [0.5, -1, 0.2, 0.2, 0.7]))).toEqual([0.5, null, 0.2, 0.2, 0.7]);
    expect(footage.opened).toBe(4);
  });

  it('are not asked for ever', async () => {
    const pictures = [picturesAt(new Footage([0.2], true), [0.1, 0.2]), samplesOf(new Footage([0.2], true))];
    for (const broken of pictures) await expect(read(broken)).rejects.toThrow('Decoder failure');
    expect(console.warn).toHaveBeenCalledTimes(6);
  });
});
