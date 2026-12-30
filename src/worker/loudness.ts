/** Loudness measurement (ITU-R BS.1770) and peak limiting for interleaved stereo at 48 kHz. */

export const SAMPLE_RATE = 48_000;

const STEP = SAMPLE_RATE / 10;
const toLufs = (energy: number) => -0.691 + 10 * Math.log10(energy);

/** Integrated loudness of everything that was added. */
export class LoudnessMeter {
  /** What the two filters remember of each channel. */
  readonly #memory = [new Float64Array(4), new Float64Array(4)] as const;
  /** Energy of every 100 ms. */
  readonly #steps: number[] = [];
  #energy = 0;
  #count = 0;

  add(samples: Float32Array): void {
    // In pieces that end where a step ends.
    for (let from = 0; from + 1 < samples.length;) {
      const frames = Math.min(STEP - this.#count, Math.floor((samples.length - from) / 2));
      this.#energy += this.#weigh(samples, from, frames, 0) + this.#weigh(samples, from, frames, 1);
      this.#count += frames;
      from += frames * 2;
      if (this.#count === STEP) {
        this.#steps.push(this.#energy / STEP);
        this.#energy = 0;
        this.#count = 0;
      }
    }
  }

  /** Energy of one channel after two filters that imitate how the head and the ear weigh frequencies. */
  #weigh(samples: Float32Array, from: number, frames: number, channel: 0 | 1): number {
    const memory = this.#memory[channel];
    let [shelf1, shelf2, high1, high2] = memory as unknown as [number, number, number, number];
    let energy = 0;
    for (let index = from + channel; index < from + frames * 2; index += 2) {
      const sample = samples[index]!;
      const raised = 1.53512485958697 * sample + shelf1;
      shelf1 = -2.69169618940638 * sample + 1.69065929318241 * raised + shelf2;
      shelf2 = 1.19839281085285 * sample - 0.73248077421585 * raised;
      const weighted = raised + high1;
      high1 = -2 * raised + 1.99004745483398 * weighted + high2;
      high2 = raised - 0.99007225036621 * weighted;
      energy += weighted * weighted;
    }
    memory.set([shelf1, shelf2, high1, high2]);
    return energy;
  }

  /** LUFS, or null when there is nothing but silence. */
  result(): number | null {
    // Blocks of 400 ms, one every 100 ms. Something shorter counts as a single block.
    const blocks: number[] = [];
    for (let index = 0; index + 4 <= this.#steps.length; index += 1) {
      blocks.push(this.#steps.slice(index, index + 4).reduce((sum, value) => sum + value, 0) / 4);
    }
    if (blocks.length === 0) {
      const total = this.#steps.reduce((sum, value) => sum + value * STEP, 0) + this.#energy;
      const count = this.#steps.length * STEP + this.#count;
      if (count > 0) blocks.push(total / count);
    }
    const audible = blocks.filter((energy) => energy > 0 && toLufs(energy) > -70);
    if (audible.length === 0) return null;
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    // Quiet passages do not make the loud ones louder.
    const threshold = toLufs(mean(audible)) - 10;
    return toLufs(mean(audible.filter((energy) => toLufs(energy) > threshold)));
  }
}

/**
 * Keeps peaks below a ceiling. It looks a few milliseconds ahead and turns the
 * sound down before a peak arrives, so nothing is cut off.
 */
export class Limiter {
  static readonly DELAY = 240;
  readonly #ceiling: number;
  readonly #gain: number;
  readonly #recovery: number;
  /** Samples that wait for their gain, as rings of `DELAY` frames. */
  readonly #waiting = new Float32Array(Limiter.DELAY * 2);
  /** Positions with ever larger gains: the first is the smallest gain of the window. */
  readonly #queue: { at: number; gain: number }[] = [];
  readonly #smoothing = new Float64Array(Limiter.DELAY).fill(1);
  #sum = Limiter.DELAY;
  #held = 1;
  #position = 0;

  constructor(gain = 1, ceiling = 10 ** (-1.2 / 20), releaseSeconds = 0.12) {
    this.#gain = gain;
    this.#ceiling = ceiling;
    this.#recovery = 1 - Math.exp(-1 / (releaseSeconds * SAMPLE_RATE));
  }

  /** Works in place. What comes out is `DELAY` frames behind what went in. */
  process(samples: Float32Array): void {
    const length = Limiter.DELAY;
    for (let index = 0; index + 1 < samples.length; index += 2) {
      const left = samples[index]! * this.#gain;
      const right = samples[index + 1]! * this.#gain;
      const peak = Math.max(Math.abs(left), Math.abs(right));
      const needed = peak > this.#ceiling ? this.#ceiling / peak : 1;

      while (this.#queue.length > 0 && this.#queue.at(-1)!.gain >= needed) this.#queue.pop();
      this.#queue.push({ at: this.#position, gain: needed });
      // The sample that leaves now is `length` old and must still count.
      if (this.#queue[0]!.at < this.#position - length) this.#queue.shift();
      const lowest = this.#queue[0]!.gain;
      this.#held = Math.min(lowest, this.#held + (1 - this.#held) * this.#recovery);

      // Averaging over the window turns every step into a ramp that ends in time.
      const slot = this.#position % length;
      this.#sum += this.#held - this.#smoothing[slot]!;
      this.#smoothing[slot] = this.#held;
      const gain = Math.min(1, this.#sum / length);

      samples[index] = this.#waiting[slot * 2]! * gain;
      samples[index + 1] = this.#waiting[slot * 2 + 1]! * gain;
      this.#waiting[slot * 2] = left;
      this.#waiting[slot * 2 + 1] = right;
      this.#position += 1;
    }
  }
}
