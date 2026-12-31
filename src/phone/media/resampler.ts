/** Neighbours on each side that count for a sample, when the rate does not go down. */
const REACH = 24;
/** How much of the frequencies below the limit stays. What is above the limit would come back as noise. */
const PASS = 0.94;
/** Shape of the Kaiser window. Unwanted frequencies end up 80 dB below the others. */
const BETA = 8;

const greatestDivisor = (a: number, b: number): number => (b === 0 ? a : greatestDivisor(b, a % b));

/** The modified Bessel function of order zero. */
function bessel(x: number): number {
  let [sum, term] = [1, 1];
  for (let k = 1; term > sum * 1e-9; k += 1) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/** Changes the sample rate of a sound that arrives in pieces. */
export class Resampler {
  /** The rates as a fraction: `down` samples become `up`. */
  readonly #up: number;
  readonly #down: number;
  readonly #reach: number;
  /** One row of weights for every place that a new sample can have between two old ones. */
  readonly #weights: Float32Array;
  /** Samples that are still needed. The first one has the number `#first`. */
  #waiting: Float32Array;
  #first: number;
  #given = 0;
  #taken = 0;

  constructor(from: number, to: number) {
    const divisor = greatestDivisor(from, to);
    [this.#up, this.#down] = [to / divisor, from / divisor];
    const limit = Math.min(1, to / from) * PASS;
    this.#reach = Math.ceil(REACH / Math.min(1, to / from));
    const length = 2 * this.#reach;
    this.#weights = new Float32Array(this.#up * length);
    for (let place = 0; place < this.#up; place += 1) {
      const row = this.#weights.subarray(place * length, (place + 1) * length);
      let sum = 0;
      for (let index = 0; index < length; index += 1) {
        const distance = index - this.#reach + 1 - place / this.#up;
        const angle = Math.PI * distance * limit;
        const window = bessel(BETA * Math.sqrt(Math.max(0, 1 - (distance / this.#reach) ** 2))) / bessel(BETA);
        row[index] = (angle === 0 ? 1 : Math.sin(angle) / angle) * window;
        sum += row[index]!;
      }
      for (let index = 0; index < length; index += 1) row[index]! /= sum;
    }
    // Before the beginning there is silence.
    this.#waiting = new Float32Array(this.#reach);
    this.#first = -this.#reach;
  }

  /** All new samples that can be calculated with what is there. */
  push(samples: Float32Array): Float32Array {
    if (this.#up === this.#down) return samples;
    this.#given += samples.length;
    return this.#take(samples, Number.POSITIVE_INFINITY);
  }

  /** The rest, as if there was silence afterwards. */
  end(): Float32Array {
    if (this.#up === this.#down) return new Float32Array();
    return this.#take(new Float32Array(this.#reach), Math.round((this.#given * this.#up) / this.#down));
  }

  #take(samples: Float32Array, most: number): Float32Array {
    const [up, down, reach, weights] = [this.#up, this.#down, this.#reach, this.#weights];
    const waiting = new Float32Array(this.#waiting.length + samples.length);
    waiting.set(this.#waiting);
    waiting.set(samples, this.#waiting.length);
    const end = this.#first + waiting.length;
    // The last new sample whose neighbours are all there.
    const until = Math.max(this.#taken, Math.min(most, Math.ceil(((end - reach) * up) / down)));
    const result = new Float32Array(until - this.#taken);
    for (let index = 0; index < result.length; index += 1) {
      const position = (this.#taken + index) * down;
      const whole = Math.floor(position / up);
      const row = (position - whole * up) * 2 * reach;
      const start = whole - reach + 1 - this.#first;
      let sum = 0;
      for (let near = 0; near < 2 * reach; near += 1) sum += waiting[start + near]! * weights[row + near]!;
      result[index] = sum;
    }
    this.#taken = until;
    const needed = Math.floor((until * down) / up) - reach + 1;
    this.#waiting = waiting.slice(Math.max(0, needed - this.#first));
    this.#first = Math.max(this.#first, needed);
    return result;
  }
}
